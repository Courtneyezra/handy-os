/**
 * The one price writer, over two seeded businesses: the engine's draft, the handyman's approve or
 * edit inside and outside the envelope, the operator's decision, and what is refused. A fake model
 * and a scripted estimator; an embedded Postgres.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { customerInputSequence, deliveryReported, receiveMessage, sendMessage } from '@handy-os/comms';
import { createFakeProviders, triedThroughSuspension } from '@handy-os/comms/testing';
import {
  APPROVED_TEMPLATES,
  APPROVED_TEMPLATE_SETTING,
  exceptionKey,
  partyActor,
  QUOTE_CALL_LINE,
  QUOTE_SPOKE_LINE,
  QUOTE_READY_TEMPLATE,
  queueMaxAttempts,
  systemActor,
} from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, writeSetting, type BusinessScope } from '@handy-os/db';
import {
  approveKnowledgeEntry,
  listKnowledgeBase,
  markKnowledgeFactChecked,
  openException,
  transitionJobStage,
} from '@handy-os/desk';
import {
  createTestDatabase,
  failure,
  seedTestBusinesses,
  type SeededBusiness,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import {
  addIdentifier,
  assignRole,
  confirmPartyName,
  createParty,
  PermissionDeniedError,
} from '@handy-os/identity';
import { and, eq, sql } from 'drizzle-orm';
import type { IntakeLine } from './estimator';
import {
  backfillQuotedStages,
  deliverApprovedQuote,
  deliverQuoteNow,
  type QuoteMessageFacts,
  QUOTE_QUESTIONS_LINE,
  quoteLink,
  lastSentQuote,
  quoteReadyWords,
  recentChat,
  requeueRefusedQuoteLink,
  retryApprovedQuoteLink,
  sendQuoteLinkAgain,
} from './deliver-quote';
import { overrideInstantPrice } from './picks';
import {
  acceptOfferedQuote,
  approveOrEditQuote,
  reviewQuoteScope,
  decideHeldQuote,
  decideQuoteLines,
  declineOfferedQuote,
  withdrawOfferWithin,
  JobNotFoundError,
  QuoteEditRejectedError,
  QuoteVersionNotFoundError,
  recordImportedQuote,
  importedLinesToRefile,
  refileImportedLine,
  StaleQuoteVersionError,
} from './price-writer';
import { QuoteEconomicsError, raiseQuoteEconomics } from './economics';
import { handymanPayOf, payOf } from './pay';
import { listHeldQuoteVersions, loadQuoteForJob, loadQuoteVersion } from './quotes';
import { draftQuoteFromIntake } from './route';
import { loadPricingSettings, pricingSettingKey, type PricingSettings } from './settings';
import { createFakeModel, createFakeRunner, draftUnsent, holdAsBefore, type FakeModel } from './testing';

const TEST = systemActor('test');
let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
});
afterAll(() => t.close());

/** A fresh job in a business, assigned to its seeded handyman unless told otherwise. */
async function newJob(
  business: SeededBusiness,
  options: { assigned?: boolean; customerPartyId?: string; title?: string } = {},
): Promise<string> {
  const customerPartyId = options.customerPartyId ?? business.parties.customer;
  return withBusiness(t.db, business, async (scope) => {
    const objectiveId = randomUUID();
    await scope.tx.insert(schema.objectives).values({
      id: objectiveId,
      businessId: scope.businessId,
      title: options.title ?? 'Tap and shelves',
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
    if (options.assigned !== false) {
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
    }
    return jobId;
  });
}

/** Another handyman in the business: holds the role, assigned to nothing. */
async function anotherHandyman(business: SeededBusiness): Promise<string> {
  return withBusiness(t.db, business, async (scope) => {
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
}

async function setPricingSetting<K extends keyof PricingSettings>(
  business: SeededBusiness,
  name: K,
  value: unknown,
) {
  await withBusiness(t.db, business, (scope) =>
    writeSetting(scope, { key: pricingSettingKey(name), value, by: TEST }),
  );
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
const goodRunner = () =>
  createFakeRunner(async (call) => {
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
  });
const goodModel = () => createFakeModel({ priceFor: (id) => (id === 'line_1' ? 9_000 : 12_000) });

/** A job with the engine's draft on it: tap 90 + shelves 120 labour, 8% off the labour, one cartridge. */
async function draftedJob(
  business: SeededBusiness = seeded.first,
  llm: FakeModel = goodModel(),
  job: Parameters<typeof newJob>[1] = {},
  { heldForBen = true } = {},
) {
  const jobId = await newJob(business, job);
  // Handy's price goes as its draft lands, so a draft that waits for a decision is one held from
  // before for being over the line Ben checked first.
  const input = { jobId, intakeLines: intake };
  const deps = { llm, runner: goodRunner(), retryDelayMs: 0 };
  if (!heldForBen) return { jobId, ...(await draftQuoteFromIntake(t.db, business, input, deps)), llm };
  const drafted = await draftUnsent(t.db, business, input, deps);
  await holdAsBefore(t.db, business, drafted.versionId);
  return { jobId, ...drafted, llm };
}

/** Handy's price as it goes to the customer: the quote that stands on a job where extra work is found. */
const standingQuote = () => draftedJob(seeded.first, goodModel(), {}, { heldForBen: false });

/** The operator's change that leaves the price short of its costs: a change of the quote itself waits. */
async function heldChange(versionId: string, lines: unknown[]) {
  const { settings } = await withBusiness(t.db, seeded.first, loadPricingSettings);
  try {
    await setPricingSetting(seeded.first, 'handymanLabourSharePercent', 100);
    const held = await approveOrEditQuote(t.db, seeded.first, {
      versionId,
      byPartyId: seeded.first.parties.operator,
      edit: { lines },
    });
    expect(held.status).toBe('held');
    return held;
  } finally {
    await setPricingSetting(seeded.first, 'handymanLabourSharePercent', settings.handymanLabourSharePercent);
  }
}

const version = (business: SeededBusiness, versionId: string) =>
  withBusiness(t.db, business, async (scope) => {
    const view = await loadQuoteVersion(scope, versionId);
    if (!view) throw new Error(`no version ${versionId}`);
    return view;
  });
const jobQuote = (business: SeededBusiness, jobId: string) =>
  withBusiness(t.db, business, (scope) => loadQuoteForJob(scope, jobId));
const eventsAbout = (subjectId: string) =>
  t.admin<{ type: string; actor: string }>(
    `select type, actor from events where subject_id = $1 order by seq`,
    [subjectId],
  );

/** A phone call that connected for `seconds` between the customer and us, as the bridge records one. */
async function recordCall(
  scope: BusinessScope,
  customerPartyId: string,
  seconds: number,
  occurredAt: Date = new Date(),
) {
  const bridgeId = randomUUID();
  await scope.tx.insert(schema.bridgeCalls).values({
    id: bridgeId,
    businessId: scope.businessId,
    direction: 'outbound',
    status: 'completed',
    whisper: '',
    customerPartyId,
    durationSeconds: seconds,
    occurredAt,
  });
  await appendEvent(scope, {
    type: 'bridge.noted',
    actor: TEST,
    subjectId: bridgeId,
    payload: {},
    idempotencyKey: `test-call:${bridgeId}`,
  });
}

describe('the engine’s draft', () => {
  it('estimates, prices through the engine and stores the draft with its guardrails, materials and events', async () => {
    const { jobId, quoteId, versionId, versionNo, created, estimatorFailed, llm } = await draftedJob();
    expect({ versionNo, created, estimatorFailed }).toEqual({
      versionNo: 1,
      created: true,
      estimatorFailed: null,
    });
    // Point, low and high runs of the one engine.
    expect(llm.callsFor('price_lines')).toHaveLength(3);

    const draft = await version(seeded.first, versionId);
    expect(draft).toMatchObject({
      jobId,
      quoteId,
      status: 'draft',
      createdBy: 'agent:pricing-engine',
      approvedBy: null,
      envelopeCheck: null,
      supersedesVersionId: null,
      labourPence: 21_000,
      batchDiscountPercent: 8,
      discountPence: 1_700,
      materialsPence: 1_100,
      totalPence: 20_400,
      engineTotalPence: 20_400,
      depositPence: 6_900,
    });
    expect(draft.messaging).toMatchObject({ requiresHumanReview: false });
    expect(draft.pricing).toMatchObject({
      signals: { urgency: 'standard', materialsSupply: 'we_supply' },
      modelFallback: false,
      estimate: {
        lines: [
          { lineKey: 'line_1', modelMinutes: 60, timeSource: 'model' },
          { lineKey: 'line_2', modelMinutes: 90, timeSource: 'model' },
        ],
        addedFromThread: [],
      },
    });

    const [tap, shelves] = draft.lines;
    expect(tap).toMatchObject({
      lineKey: 'line_1',
      category: 'plumbing_minor',
      priceBasis: 'model',
      minutes: 60,
      aiMinutes: 60,
      minutesLow: 45,
      minutesHigh: 80,
      allowanceMinutes: 12,
      timeSource: 'model',
      labourPence: 9_000,
      aiLabourPence: 9_000,
      // The guardrails the engine held the line to, stored beside the price.
      floorPence: 7_200,
      ceilingPence: 18_000,
      materialsCostPence: 899,
      materialsPence: 1_100,
      // Its share of the batch discount: the lines add up to the total, VAT inside each.
      adjustmentPence: -800,
      vatRateBps: 2000,
      vatPence: 1_550,
      linePence: 9_300,
      assumptions: ['isolation valve works'],
    });
    expect(tap?.materials).toEqual([
      {
        skuId: seeded.first.skuIds['MAT-TAP-CART-35'],
        skuCode: 'MAT-TAP-CART-35',
        name: '35mm ceramic tap cartridge',
        quantity: 1,
        unitCostPence: 899,
        receiptDocumentId: null,
      },
    ]);
    expect(shelves).toMatchObject({
      lineKey: 'line_2',
      labourPence: 12_000,
      floorPence: 10_800,
      ceilingPence: 16_500,
      allowanceMinutes: 18,
      materials: [],
    });
    expect(draft.lines.reduce((sum, l) => sum + l.linePence, 0)).toBe(draft.totalPence);

    // Every row has its event.
    expect(await eventsAbout(quoteId)).toEqual([{ type: 'quote.opened', actor: 'agent:pricing-engine' }]);
    expect(await eventsAbout(versionId)).toEqual([
      { type: 'quote.version_drafted', actor: 'agent:pricing-engine' },
      { type: 'quote.version_held_for_review', actor: 'agent:picks' },
    ]);
    for (const line of draft.lines)
      expect(await eventsAbout(line.id)).toEqual([
        { type: 'quote.line_priced', actor: 'agent:pricing-engine' },
      ]);
    const [payload] = await t.admin<{ payload: unknown }>(
      `select payload from events where subject_id = $1`,
      [tap?.id],
    );
    expect(payload?.payload).toEqual({
      quoteVersionId: versionId,
      position: 0,
      category: 'plumbing_minor',
      minutes: 60,
      labourPence: 9_000,
      materialsPence: 1_100,
      floorPence: 7_200,
      ceilingPence: 18_000,
      vatRateBps: 2000,
    });
  });

  it('keeps the model’s minutes when history priced the line, and flags a line added from the thread', async () => {
    const jobId = await newJob(seeded.first);
    const drafted = await draftQuoteFromIntake(
      t.db,
      seeded.first,
      {
        jobId,
        intakeLines: [
          { ...intake[0]!, notIncluded: ['making good the tiles'] },
          {
            ...intake[1]!,
            addedFromThread: true,
            reviewNote: 'The desk read possibly excluded work; the assigned handyman must decide',
          },
        ],
      },
      { llm: goodModel(), runner: goodRunner(), history: async () => [40, 50, 90], retryDelayMs: 0 },
    );
    const draft = await version(seeded.first, drafted.versionId);
    const [tap, shelves] = draft.lines;
    expect(tap).toMatchObject({
      timeSource: 'history',
      aiMinutes: 50,
      notIncluded: ['making good the tiles'],
      checkThis: false,
    });
    expect(shelves).toMatchObject({
      timeSource: 'history',
      aiMinutes: 50,
      checkThis: true,
    });
    expect(shelves?.checkReason).toContain('added from the thread, check first');
    expect(shelves?.checkReason).toContain('possibly excluded work');
    expect(shelves?.assumptions).not.toContain(
      'The desk read possibly excluded work; the assigned handyman must decide',
    );
    expect(draft.pricing).toMatchObject({
      estimate: {
        lines: [
          { lineKey: 'line_1', modelMinutes: 60, timeSource: 'history' },
          { lineKey: 'line_2', modelMinutes: 90, timeSource: 'history' },
        ],
        addedFromThread: ['line_2'],
      },
    });
  });

  it('makes one draft per scope of a job: asked again it prices nothing; a new scope supersedes the old draft', async () => {
    const first = await draftedJob();
    const again = createFakeModel();
    const repeat = await draftQuoteFromIntake(
      t.db,
      seeded.first,
      { jobId: first.jobId, intakeLines: intake },
      { llm: again, runner: goodRunner() },
    );
    expect(repeat).toMatchObject({ versionId: first.versionId, created: false });
    expect(again.calls).toEqual([]);

    await withBusiness(t.db, seeded.first, async (scope) => {
      await scope.tx.update(schema.jobs).set({ scopeVersion: 2 }).where(eq(schema.jobs.id, first.jobId));
      await appendEvent(scope, {
        type: 'job.stage_changed',
        actor: TEST,
        subjectId: first.jobId,
        payload: { from: 'scoping', to: 'scoping' },
        idempotencyKey: `test:rescope:${first.jobId}`,
      });
    });
    const rescoped = await draftQuoteFromIntake(
      t.db,
      seeded.first,
      { jobId: first.jobId, intakeLines: intake },
      { llm: goodModel(), runner: goodRunner(), retryDelayMs: 0 },
    );
    expect(rescoped).toMatchObject({ quoteId: first.quoteId, versionNo: 2, created: true });
    expect((await version(seeded.first, first.versionId)).status).toBe('superseded');
    expect((await jobQuote(seeded.first, first.jobId))?.current?.id).toBe(rescoped.versionId);
  });

  it('still drafts when the estimator fails: reference-rate prices, every line flagged, and the price goes', async () => {
    const jobId = await newJob(seeded.first);
    const llm = createFakeModel();
    const drafted = await draftQuoteFromIntake(
      t.db,
      seeded.first,
      { jobId, intakeLines: intake },
      { llm, runner: createFakeRunner(async () => Promise.reject(new Error('the model is down'))) },
    );
    expect(drafted.estimatorFailed).toBe('the model is down');
    expect(llm.calls).toEqual([]);
    const draft = await version(seeded.first, drafted.versionId);
    expect(draft.lines.map((l) => [l.priceBasis, l.aiMinutes, l.checkThis, l.labourPence])).toEqual([
      ['reference', null, true, 6_000],
      ['reference', null, true, 6_000],
    ]);
    expect(draft.lines[0]?.checkReason).toMatch(/^estimator failed: the model is down/);

    expect(draft).toMatchObject({ status: 'approved', approvedBy: 'agent:picks' });
  });

  it('refuses a job this business does not have', async () => {
    const deps = { llm: createFakeModel(), runner: goodRunner() };
    await expect(
      draftQuoteFromIntake(t.db, seeded.first, { jobId: randomUUID(), intakeLines: intake }, deps),
    ).rejects.toBeInstanceOf(JobNotFoundError);
    const theirs = await newJob(seeded.second);
    await expect(
      draftQuoteFromIntake(t.db, seeded.first, { jobId: theirs, intakeLines: intake }, deps),
    ).rejects.toBeInstanceOf(JobNotFoundError);
    expect(deps.llm.calls).toEqual([]);
  });
});

describe('Ben approves or edits', () => {
  const handyman = () => seeded.first.parties.contractor;
  const operator = () => seeded.first.parties.operator;

  it('approves the draft as it stands, in Ben’s name, without a new version', async () => {
    const { versionId, quoteId } = await draftedJob();
    const decision = await approveOrEditQuote(t.db, seeded.first, {
      versionId,
      byPartyId: seeded.first.parties.operator,
    });
    expect(decision).toMatchObject({
      quoteId,
      versionId,
      versionNo: 1,
      status: 'approved',
      totalPence: 20_400,
      depositPence: 6_900,
    });
    expect(decision.envelope).toEqual({ check: 'inside', breaches: [] });
    expect(await version(seeded.first, versionId)).toMatchObject({
      status: 'approved',
      approvedBy: partyActor(operator()),
      envelopeCheck: 'inside',
    });
    expect((await eventsAbout(versionId)).map((e) => e.type)).toEqual([
      'quote.version_drafted',
      'quote.version_held_for_review',
      'quote.version_approved',
    ]);
    // There is nothing left to approve.
    await expect(
      approveOrEditQuote(t.db, seeded.first, { versionId, byPartyId: operator() }),
    ).rejects.toThrow(/already approved/);
  });

  it('changes a time and the materials: the engine recalculates, and the edit is approved', async () => {
    const { jobId, versionId, llm } = await draftedJob();
    const asked = llm.calls.length;
    const decision = await approveOrEditQuote(t.db, seeded.first, {
      versionId,
      byPartyId: seeded.first.parties.operator,
      edit: {
        lines: [
          {
            lineKey: 'line_1',
            minutes: 75,
            materials: [
              { skuCode: 'MAT-TAP-CART-35', quantity: 1 },
              { skuCode: 'MAT-PTFE', quantity: 2 },
            ],
          },
        ],
      },
    });
    // No model was asked: an edit is the engine's arithmetic and nothing else.
    expect(llm.calls).toHaveLength(asked);
    expect(decision).toMatchObject({
      versionNo: 2,
      status: 'approved',
      envelope: { check: 'inside', breaches: [] },
    });
    expect(decision.versionId).not.toBe(versionId);

    const edited = await version(seeded.first, decision.versionId);
    const [tap, shelves] = edited.lines;
    // 72 engine minutes became 87 at the rate the engine priced them: 90 x 87/72 = 108.75, to the pound.
    expect(tap).toMatchObject({
      minutes: 75,
      aiMinutes: 60,
      timeSource: 'operator',
      priceBasis: 'scaled',
      suggestedPence: 10_875,
      labourPence: 10_900,
      aiLabourPence: 9_000,
    });
    // 8.99 + 2 x 0.99 at 27%, to the pound.
    expect(tap).toMatchObject({ materialsCostPence: 1_097, materialsPence: 1_400 });
    expect(tap?.materials.map((m) => [m.skuCode, m.quantity])).toEqual([
      ['MAT-PTFE', 2],
      ['MAT-TAP-CART-35', 1],
    ]);
    // The line they did not touch is exactly what it was.
    expect(shelves).toMatchObject({
      minutes: 90,
      timeSource: 'model',
      priceBasis: 'model',
      labourPence: 12_000,
    });
    expect(edited).toMatchObject({
      status: 'approved',
      createdBy: partyActor(operator()),
      approvedBy: partyActor(operator()),
      supersedesVersionId: versionId,
      envelopeCheck: 'inside',
      labourPence: 22_900,
      discountPence: 1_800,
      materialsPence: 1_400,
      totalPence: 22_500,
      engineTotalPence: 20_400,
    });
    expect(edited.depositPence).toBe(decision.depositPence);

    // The draft is superseded, not edited: its prices are what the engine drafted.
    expect(await version(seeded.first, versionId)).toMatchObject({
      status: 'superseded',
      totalPence: 20_400,
    });
    expect((await jobQuote(seeded.first, jobId))?.current?.id).toBe(decision.versionId);
    expect((await eventsAbout(versionId)).map((e) => e.type)).toEqual([
      'quote.version_drafted',
      'quote.version_held_for_review',
      'quote.version_superseded',
    ]);
    expect(await eventsAbout(decision.versionId)).toEqual([
      { type: 'quote.version_approved', actor: partyActor(operator()) },
    ]);
  });

  it('a change of price-list materials stays inside when the times stay on their steps', async () => {
    const { versionId } = await draftedJob();
    const decision = await approveOrEditQuote(t.db, seeded.first, {
      versionId,
      byPartyId: seeded.first.parties.operator,
      edit: { lines: [{ lineKey: 'line_2', materials: [{ skuCode: 'MAT-TV-BRACKET-55', quantity: 4 }] }] },
    });
    expect(decision).toMatchObject({ status: 'approved', envelope: { check: 'inside', breaches: [] } });
  });

  it('the operator rewords a line’s steps and assumptions: the wording moves to the new version and no price moves', async () => {
    const { versionId } = await draftedJob();
    const before = await version(seeded.first, versionId);
    const steps = [
      'Isolate water: turn off the supply at the valve under the sink',
      'Fit new tap: connect the mixer and its flexible hoses',
      'Test and tidy: check for leaks and clear away the old tap',
    ];
    const decision = await approveOrEditQuote(t.db, seeded.first, {
      versionId,
      byPartyId: operator(),
      edit: { lines: [{ lineKey: 'line_1', steps, assumptions: ['The isolation valve turns freely'] }] },
    });
    const after = await version(seeded.first, decision.versionId);
    expect(after.id).not.toBe(versionId);
    expect(after.lines[0]).toMatchObject({
      scopeSteps: steps,
      assumptions: ['The isolation valve turns freely'],
    });
    expect(after.lines.map((l) => [l.lineKey, l.linePence, l.labourPence, l.materialsPence])).toEqual(
      before.lines.map((l) => [l.lineKey, l.linePence, l.labourPence, l.materialsPence]),
    );
    expect(decision.totalPence).toBe(before.totalPence);
  });

  it('the operator adds and removes lines: the engine prices an added line, of free text or from the catalogue', async () => {
    const { versionId } = await draftedJob();
    const decision = await approveOrEditQuote(t.db, seeded.first, {
      versionId,
      byPartyId: operator(),
      edit: {
        lines: [
          { lineKey: 'line_2', remove: true },
          {
            lineKey: 'extra_1',
            add: { title: 'Ease the sticking back door', category: 'door_fitting', minutes: 60 },
          },
          {
            lineKey: 'extra_2',
            add: { skuCode: 'SHELF-FIT-01', unitCount: 3 },
            materials: [{ skuCode: 'MAT-SHELF-BRKT', quantity: 3 }],
          },
        ],
      },
    });
    // What the operator approves is approved wherever it sits; the free-text line is still outside.
    expect(decision.status).toBe('approved');
    expect(decision.envelope.breaches.map((b) => b.kind)).toEqual(['no_ai_estimate']);
    const approved = await version(seeded.first, decision.versionId);
    expect(
      approved.lines.map((l) => [
        l.lineKey,
        l.priceBasis,
        l.minutes,
        l.aiMinutes,
        l.labourPence,
        l.timeSource,
      ]),
    ).toEqual([
      ['line_1', 'model', 60, 60, 9_000, 'model'],
      // An hour at the door-fitting reference rate, raised to the minimum margin an hour.
      ['extra_1', 'reference', 60, null, 6_000, 'operator'],
      // Three shelves from the catalogue: 3 x 35, and 3 x 20 minutes plus 15 of setup.
      ['extra_2', 'catalogue', 75, 75, 10_500, 'catalogue'],
    ]);
    expect(approved.lines[1]).toMatchObject({
      checkThis: true,
      checkReason: 'added by the operator, not estimated',
    });
    expect(approved.lines[2]).toMatchObject({
      skuId: seeded.first.skuIds['SHELF-FIT-01'],
      unitCount: 3,
      floorPence: null,
    });
    const added = approved.lines.find((l) => l.lineKey === 'extra_2');
    expect(added?.aiMinutes).toBe(added?.minutes);
    expect(approved.lines.reduce((sum, l) => sum + l.linePence, 0)).toBe(approved.totalPence);
  });

  it('a service added in an edit is priced for the job’s date: a Saturday adds its weekend premium, as the engine’s draft would', async () => {
    const jobId = await newJob(seeded.first);
    const drafted = await draftQuoteFromIntake(
      t.db,
      seeded.first,
      { jobId, intakeLines: intake, scheduledDate: '2026-10-10' },
      { llm: goodModel(), runner: goodRunner(), retryDelayMs: 0 },
    );
    const decision = await approveOrEditQuote(t.db, seeded.first, {
      versionId: drafted.versionId,
      byPartyId: seeded.first.parties.operator,
      edit: {
        lines: [
          { lineKey: 'line_2', remove: true },
          { lineKey: 'extra_1', add: { skuCode: 'TV-MOUNT-01' } },
        ],
      },
    });
    const edited = await version(seeded.first, decision.versionId);
    // £75 from the catalogue, and £10 for a Saturday.
    expect(edited.lines.find((l) => l.lineKey === 'extra_1')).toMatchObject({
      priceBasis: 'catalogue',
      labourPence: 8_500,
    });
  });

  it('never takes a price: a typed price, a material that is not on the price list and a withdrawn item are refused, and nothing is written', async () => {
    const { versionId, jobId } = await draftedJob();
    const versions = async () =>
      (
        await t.admin(
          `select 1 from quote_versions v join quotes q on q.id = v.quote_id where q.job_id = $1`,
          [jobId],
        )
      ).length;
    const attempt = (edit: unknown) =>
      approveOrEditQuote(t.db, seeded.first, { versionId, byPartyId: seeded.first.parties.operator, edit });

    for (const edit of [
      { lines: [{ lineKey: 'line_1', labourPence: 5_000 }] },
      { lines: [{ lineKey: 'line_1', pricePence: 5_000, minutes: 60 }] },
      { lines: [{ lineKey: 'line_1', materials: [{ skuCode: 'MAT-PTFE', quantity: 1, unitCostPence: 1 }] }] },
      { totalPence: 10_000, lines: [] },
    ]) {
      const refused = attempt(edit);
      await expect(refused).rejects.toBeInstanceOf(QuoteEditRejectedError);
      await expect(refused).rejects.toThrow(/A price is never typed/);
    }
    await expect(
      attempt({ lines: [{ lineKey: 'line_1', materials: [{ skuCode: 'A-BOX-OF-SCREWS', quantity: 1 }] }] }),
    ).rejects.toThrow(/not on the price list: A-BOX-OF-SCREWS/);
    await expect(
      attempt({ lines: [{ lineKey: 'line_1', materials: [{ skuCode: 'MAT-DISCONTINUED', quantity: 1 }] }] }),
    ).rejects.toBeInstanceOf(QuoteEditRejectedError);
    await expect(
      approveOrEditQuote(t.db, seeded.first, {
        versionId,
        byPartyId: operator(),
        edit: { lines: [{ lineKey: 'x', add: { skuCode: 'OLD-SERVICE-01' } }] },
      }),
    ).rejects.toThrow(/cannot price/);
    expect(await versions()).toBe(1);
    expect((await version(seeded.first, versionId)).status).toBe('draft');
  });

  it('refuses a version that no longer stands: something replaced it while the screen was open', async () => {
    const { versionId } = await draftedJob();
    await approveOrEditQuote(t.db, seeded.first, {
      versionId,
      byPartyId: seeded.first.parties.operator,
      edit: { lines: [{ lineKey: 'line_1', minutes: 75 }] },
    });
    const stale = approveOrEditQuote(t.db, seeded.first, {
      versionId,
      byPartyId: operator(),
      edit: { lines: [{ lineKey: 'line_1', minutes: 90 }] },
    });
    await expect(stale).rejects.toBeInstanceOf(StaleQuoteVersionError);
    await expect(stale).rejects.toThrow(/is superseded, not the version that stands: reload/);
  });

  // The captain, 3 Dec 2026: only Handy's AI or Ben prices, so the job's own handyman is refused too.
  it('is the operator’s alone: the job’s handyman and everyone else are refused, and never across businesses', async () => {
    const { versionId } = await draftedJob();
    const other = await anotherHandyman(seeded.first);
    for (const partyId of [
      handyman(),
      other,
      seeded.first.parties.customer,
      seeded.first.parties.tenant,
      randomUUID(),
      'not-a-uuid',
    ]) {
      for (const edit of [undefined, { lines: [{ lineKey: 'line_1', minutes: 75 }] }]) {
        await expect(
          approveOrEditQuote(t.db, seeded.first, { versionId, byPartyId: partyId, edit }),
        ).rejects.toBeInstanceOf(PermissionDeniedError);
      }
    }
    // The other business cannot see the version at all, whoever asks.
    await expect(
      approveOrEditQuote(t.db, seeded.second, { versionId, byPartyId: seeded.second.parties.operator }),
    ).rejects.toBeInstanceOf(QuoteVersionNotFoundError);
    await expect(
      decideHeldQuote(t.db, seeded.second, {
        versionId,
        byPartyId: seeded.second.parties.operator,
        decision: 'approve',
      }),
    ).rejects.toBeInstanceOf(QuoteVersionNotFoundError);
    expect((await version(seeded.first, versionId)).status).toBe('draft');
  });
});

// Intent (ruled 3 Dec 2026): the materials trip comes at the same price. The mark is the diary's
// alone. The engine's collection fee, which reads a field of the same name, is never fed it, so a
// marked line costs what it did.
describe('the materials trip mark and the collection fee', () => {
  it('charges no collection fee when a marked quote is edited with the fee switched on', async () => {
    const { versionId } = await draftedJob();
    expect((await version(seeded.first, versionId)).lines.map((l) => l.requiresMaterialCollection)).toEqual([
      true,
      false,
    ]);
    const { settings } = await withBusiness(t.db, seeded.first, loadPricingSettings);
    try {
      await setPricingSetting(seeded.first, 'decomposedPricingEnabled', true);
      const decision = await approveOrEditQuote(t.db, seeded.first, {
        versionId,
        byPartyId: seeded.first.parties.operator,
        edit: { lines: [{ lineKey: 'line_1', minutes: 75 }] },
      });
      const edited = await version(seeded.first, decision.versionId);
      expect(edited.pricing).toMatchObject({ priceBuckets: { materialCollectionPence: 0 } });
      expect(edited.lines[0]!.requiresMaterialCollection).toBe(true);
    } finally {
      await setPricingSetting(seeded.first, 'decomposedPricingEnabled', settings.decomposedPricingEnabled);
    }
  });
});

describe('the operator decides', () => {
  const handyman = () => seeded.first.parties.contractor;
  const operator = () => seeded.first.parties.operator;
  const heldJob = async () => {
    const drafted = await draftedJob();
    const held = await heldChange(drafted.versionId, [
      { lineKey: 'line_1', minutes: 120 },
      {
        lineKey: 'extra_1',
        add: { title: 'Ease the sticking back door', category: 'door_fitting', minutes: 60 },
      },
    ]);
    return { ...drafted, heldVersionId: held.versionId };
  };

  it('keeps the draft’s batch discount: the same lines get the same price however the edits were split', async () => {
    const swap = [
      { lineKey: 'line_2', remove: true as const },
      { lineKey: 'extra_1', add: { skuCode: 'TV-MOUNT-01' } },
    ];
    const once = await draftedJob();
    const together = await approveOrEditQuote(t.db, seeded.first, {
      versionId: once.versionId,
      byPartyId: operator(),
      edit: { lines: swap },
    });

    const split = await draftedJob();
    const removed = await approveOrEditQuote(t.db, seeded.first, {
      versionId: split.versionId,
      byPartyId: operator(),
      edit: { lines: [swap[0]] },
    });
    expect((await version(seeded.first, removed.versionId)).batchDiscountPercent).toBe(0);
    const added = await approveOrEditQuote(t.db, seeded.first, {
      versionId: removed.versionId,
      byPartyId: operator(),
      edit: { lines: [swap[1]] },
    });

    expect((await version(seeded.first, together.versionId)).batchDiscountPercent).toBe(8);
    expect((await version(seeded.first, added.versionId)).batchDiscountPercent).toBe(8);
    expect(added.totalPence).toBe(together.totalPence);
  });

  it('approves a held version in the operator’s name, and it replaces the version that stood', async () => {
    const { jobId, versionId, heldVersionId } = await heldJob();
    // The handyman cannot decide his own exception.
    await expect(
      decideHeldQuote(t.db, seeded.first, {
        versionId: heldVersionId,
        byPartyId: handyman(),
        decision: 'approve',
      }),
    ).rejects.toBeInstanceOf(PermissionDeniedError);
    const decision = await decideHeldQuote(t.db, seeded.first, {
      versionId: heldVersionId,
      byPartyId: operator(),
      decision: 'approve',
    });
    expect(decision).toMatchObject({ versionId: heldVersionId, status: 'approved' });
    expect(await version(seeded.first, heldVersionId)).toMatchObject({
      status: 'approved',
      approvedBy: partyActor(operator()),
      envelopeCheck: 'outside',
    });
    expect((await version(seeded.first, heldVersionId)).pricing).toMatchObject({
      handymanLabourSharePercent: 50,
    });
    expect((await version(seeded.first, versionId)).status).toBe('superseded');
    const quote = await jobQuote(seeded.first, jobId);
    expect(quote).toMatchObject({ current: { id: heldVersionId }, held: null });
    expect(await eventsAbout(heldVersionId)).toEqual([
      { type: 'quote.version_held', actor: partyActor(operator()) },
      { type: 'quote.version_approved', actor: partyActor(operator()) },
    ]);
    expect(
      await withBusiness(t.db, seeded.first, (scope) =>
        openException(scope, exceptionKey.outsideGuardrails(heldVersionId)),
      ),
    ).toBeNull();
    // It is decided: it cannot be decided again.
    await expect(
      decideHeldQuote(t.db, seeded.first, {
        versionId: heldVersionId,
        byPartyId: operator(),
        decision: 'decline',
      }),
    ).rejects.toBeInstanceOf(StaleQuoteVersionError);
  });

  it.each(['draft', 'held'] as const)(
    'checks the final labour share before approving a %s',
    async (standing) => {
      const initial = (await withBusiness(t.db, seeded.first, loadPricingSettings)).settings;
      try {
        const versionId =
          standing === 'held' ? (await heldJob()).heldVersionId : (await draftedJob()).versionId;
        await setPricingSetting(seeded.first, 'handymanLabourSharePercent', 100);
        const decision =
          standing === 'held'
            ? decideHeldQuote(t.db, seeded.first, { versionId, byPartyId: operator(), decision: 'approve' })
            : approveOrEditQuote(t.db, seeded.first, { versionId, byPartyId: seeded.first.parties.operator });
        if (standing === 'held') {
          await expect(decision).rejects.toMatchObject({ name: 'QuoteEconomicsError' });
          expect((await version(seeded.first, versionId)).status).toBe('held');
        } else {
          const result = await decision;
          expect(result.status).toBe('held');
          expect((await version(seeded.first, result.versionId)).pricing).toMatchObject({
            handymanLabourSharePercent: 100,
            marginCheckPassed: false,
          });
        }
      } finally {
        await setPricingSetting(
          seeded.first,
          'handymanLabourSharePercent',
          initial.handymanLabourSharePercent,
        );
      }
    },
  );

  it('declines a held version, and the version that stood goes on standing', async () => {
    const { jobId, versionId, heldVersionId } = await heldJob();
    const decision = await decideHeldQuote(t.db, seeded.first, {
      versionId: heldVersionId,
      byPartyId: operator(),
      decision: 'decline',
    });
    expect(decision.status).toBe('declined');
    expect(await version(seeded.first, heldVersionId)).toMatchObject({
      status: 'declined',
      declinedBy: partyActor(operator()),
      approvedBy: null,
    });
    expect(await jobQuote(seeded.first, jobId)).toMatchObject({
      current: { id: versionId, status: 'draft' },
      held: null,
    });
    expect(
      await withBusiness(t.db, seeded.first, (scope) =>
        openException(scope, exceptionKey.outsideGuardrails(heldVersionId)),
      ),
    ).toBeNull();
  });

  it('adjusts instead: the operator’s own edit is approved wherever it sits, and replaces what was held', async () => {
    const { versionId, heldVersionId } = await heldJob();
    const decision = await approveOrEditQuote(t.db, seeded.first, {
      versionId,
      byPartyId: operator(),
      // A time is nobody's breach now; the free-text line, which nothing estimated, is what sits outside.
      edit: {
        lines: [
          { lineKey: 'line_1', minutes: 100 },
          {
            lineKey: 'extra_1',
            add: { title: 'Ease the sticking back door', category: 'door_fitting', minutes: 60 },
          },
        ],
      },
    });
    expect(decision.status).toBe('approved');
    expect(decision.envelope).toEqual({
      check: 'outside',
      breaches: [{ kind: 'no_ai_estimate', lineKey: 'extra_1' }],
    });
    const approved = await version(seeded.first, decision.versionId);
    expect(approved).toMatchObject({
      status: 'approved',
      approvedBy: partyActor(operator()),
      envelopeCheck: 'outside',
    });
    expect(approved.lines[0]).toMatchObject({ minutes: 100, timeSource: 'operator' });
    expect((await version(seeded.first, heldVersionId)).status).toBe('superseded');
    expect(
      await withBusiness(t.db, seeded.first, (scope) =>
        openException(scope, exceptionKey.outsideGuardrails(heldVersionId)),
      ),
    ).toBeNull();
    // Still the engine's price: the operator typed a time, not a figure.
    expect(approved.lines[0]?.labourPence).toBe(Math.round((9_000 * 112) / 72 / 100) * 100);
  });
});

describe('what the database itself refuses', () => {
  it('a material that is not a row of the price list, a price outside its guardrails, an agent as approver', async () => {
    const { versionId } = await draftedJob();
    const draft = await version(seeded.first, versionId);
    const line = draft.lines[0];
    const insertMaterial = t.admin(
      `insert into quote_line_materials (id, business_id, quote_line_id, sku_id, quantity, unit_cost_pence) values ($1, $2, $3, $4, 1, 100)`,
      [randomUUID(), seeded.first.businessId, line?.id, randomUUID()],
    );
    expect(await failure(insertMaterial)).toMatch(/quote_line_materials_sku_fk/);
    // The other business's price list is not this business's price list.
    const theirs = t.admin(
      `insert into quote_line_materials (id, business_id, quote_line_id, sku_id, quantity, unit_cost_pence) values ($1, $2, $3, $4, 1, 100)`,
      [randomUUID(), seeded.first.businessId, line?.id, seeded.second.skuIds['MAT-PTFE']],
    );
    expect(await failure(theirs)).toMatch(/quote_line_materials_sku_fk/);
    expect(
      await failure(t.admin(`update quote_lines set labour_pence = 100 where id = $1`, [line?.id])),
    ).toMatch(/quote_lines_guardrail_check/);
    expect(
      await failure(
        t.admin(
          `update quote_versions set status = 'approved', approved_by = 'agent:pricing-engine', approved_at = now() where id = $1`,
          [versionId],
        ),
      ),
    ).toMatch(/quote_versions_approver_check/);
  });

  it('a price written without its event: the application role cannot change a quote line on the quiet', async () => {
    const { versionId } = await draftedJob();
    const draft = await version(seeded.first, versionId);
    // Raw SQL, as the application role: the lint would refuse the same write made through the schema.
    const quiet = withBusiness(t.db, seeded.first, ({ tx }) =>
      tx.execute(sql`update quote_lines set labour_pence = 9900 where id = ${draft.lines[0]?.id ?? ''}`),
    );
    expect(await failure(quiet)).toMatch(/no event recorded for UPDATE of quote_lines/);
    expect((await version(seeded.first, versionId)).lines[0]?.labourPence).toBe(9_000);
  });
});

describe('VAT on a line', () => {
  it('is the standard rate for a business that is registered, and none for one that is not', async () => {
    const registered = await draftedJob();
    const draft = await version(seeded.first, registered.versionId);
    // The price is what the customer pays; a sixth of it is the VAT inside, and the lines add up to the total.
    expect(draft.lines.map((l) => [l.vatRateBps, l.linePence, l.vatPence])).toEqual([
      [2000, 9_300, 1_550],
      [2000, 11_100, 1_850],
    ]);
    expect(draft.totalPence).toBe(20_400);

    const unregistered = await draftedJob(seeded.second);
    expect(
      (await version(seeded.second, unregistered.versionId)).lines.map((l) => [l.vatRateBps, l.vatPence]),
    ).toEqual([
      [0, 0],
      [0, 0],
    ]);
  });
});

describe('extra work found on site', () => {
  const handyman = () => seeded.first.parties.contractor;
  const customer = () => seeded.first.parties.customer;
  const operator = () => seeded.first.parties.operator;
  const found = (lineKey: string, minutes: number) => ({
    lines: [{ lineKey, add: { title: 'Board over the hole', category: 'general_fixing' as const, minutes } }],
  });

  it.each(['operator', 'customer', 'withdraw-held', 'withdraw-offered'] as const)(
    'closes only the terminal proposal economics exception on %s',
    async (path) => {
      const { versionId, jobId } = await standingQuote();
      const initial = (await withBusiness(t.db, seeded.first, loadPricingSettings)).settings;
      const held = path === 'operator' || path === 'withdraw-held';
      let proposal;
      try {
        if (held) await setPricingSetting(seeded.first, 'handymanLabourSharePercent', 100);
        proposal = await approveOrEditQuote(t.db, seeded.first, {
          versionId,
          byPartyId: handyman(),
          kind: 'extra_work',
          edit: found('extra-terminal', 30),
        });
      } finally {
        await setPricingSetting(
          seeded.first,
          'handymanLabourSharePercent',
          initial.handymanLabourSharePercent,
        );
      }
      expect(proposal.status).toBe(held ? 'held' : 'offered');
      const before = await version(seeded.first, proposal.versionId);
      await withBusiness(t.db, seeded.first, async (scope) => {
        if (!held) await raiseQuoteEconomics(scope, new QuoteEconomicsError(jobId, proposal.versionId, null));
        await raiseQuoteEconomics(scope, new QuoteEconomicsError(jobId, versionId, null));
        await raiseQuoteEconomics(scope, new QuoteEconomicsError(jobId, null, null));
        expect(await openException(scope, `quote_economics:${proposal.versionId}`)).not.toBeNull();
      });
      if (path === 'operator')
        await decideHeldQuote(t.db, seeded.first, {
          versionId: proposal.versionId,
          byPartyId: operator(),
          decision: 'decline',
        });
      else if (path === 'customer')
        await declineOfferedQuote(t.db, seeded.first, {
          versionId: proposal.versionId,
          byPartyId: customer(),
        });
      else
        await withBusiness(t.db, seeded.first, (scope) =>
          withdrawOfferWithin(scope, { versionId: proposal.versionId, byPartyId: handyman() }),
        );
      const after = await version(seeded.first, proposal.versionId);
      expect(after.status).toBe('declined');
      expect(after.pricing).toEqual(before.pricing);
      expect(after.totalPence).toBe(before.totalPence);
      expect(after.lines).toEqual(before.lines);
      expect((await version(seeded.first, versionId)).status).toBe('approved');
      await withBusiness(t.db, seeded.first, async (scope) => {
        expect(await openException(scope, `quote_economics:${proposal.versionId}`)).toBeNull();
        expect(await openException(scope, `quote_economics:${versionId}`)).not.toBeNull();
        expect(await openException(scope, `quote_economics:${jobId}`)).not.toBeNull();
      });
    },
  );

  // The accepted plan for extra work: "The one price writer prices the result with the system as
  // approver, never the handyman."
  it('offers a new line inside his time steps and leaves the quote that stands', async () => {
    const { versionId, jobId } = await standingQuote();
    const decision = await approveOrEditQuote(t.db, seeded.first, {
      versionId,
      byPartyId: handyman(),
      kind: 'extra_work',
      edit: found('extra-long', 480),
    });
    expect(decision.status).toBe('offered');
    expect(decision.envelope.check).toBe('inside');
    expect(await jobQuote(seeded.first, jobId)).toMatchObject({
      current: { id: versionId, status: 'approved' },
      held: null,
    });
    expect(await version(seeded.first, decision.versionId)).toMatchObject({
      status: 'offered',
      approvedBy: 'agent:extra-work',
    });
    expect((await eventsAbout(decision.versionId)).map((event) => event.type)).toContain(
      'quote.version_offered',
    );
  });

  it('holds extra work when he sends a line to Ben, and does not replace the quote that stands', async () => {
    const { versionId, jobId } = await standingQuote();
    const decision = await approveOrEditQuote(t.db, seeded.first, {
      versionId,
      byPartyId: handyman(),
      kind: 'extra_work',
      edit: { lines: [{ lineKey: 'line_1', minutes: 1 }] },
      sentToOperator: ['line_1'],
    });
    expect(decision.status).toBe('held');
    expect(decision.envelope).toEqual({
      check: 'outside',
      breaches: [{ kind: 'sent_to_operator', lineKey: 'line_1' }],
    });
    expect(await jobQuote(seeded.first, jobId)).toMatchObject({
      current: { id: versionId, status: 'approved' },
      held: { id: decision.versionId, status: 'held' },
    });
  });

  it('offers the operator’s extra work too: inside his steps it still waits for the customer', async () => {
    const { versionId, jobId } = await standingQuote();
    const decision = await approveOrEditQuote(t.db, seeded.first, {
      versionId,
      byPartyId: operator(),
      kind: 'extra_work',
      edit: found('extra-operator', 30),
    });
    expect(decision.status).toBe('offered');
    expect(await version(seeded.first, decision.versionId)).toMatchObject({
      status: 'offered',
      approvedBy: partyActor(operator()),
    });
    expect((await jobQuote(seeded.first, jobId))?.current).toMatchObject({
      id: versionId,
      status: 'approved',
    });
  });

  it('lets the customer accept it, once: the system stays the approver and the old quote is superseded', async () => {
    const { versionId, jobId } = await standingQuote();
    const offered = await approveOrEditQuote(t.db, seeded.first, {
      versionId,
      byPartyId: handyman(),
      kind: 'extra_work',
      edit: found('extra-accept', 30),
    });
    expect(offered.status).toBe('offered');

    await expect(
      acceptOfferedQuote(t.db, seeded.first, { versionId: offered.versionId, byPartyId: handyman() }),
    ).rejects.toBeInstanceOf(PermissionDeniedError);

    const accepted = await acceptOfferedQuote(t.db, seeded.first, {
      versionId: offered.versionId,
      byPartyId: customer(),
    });
    expect(accepted).toMatchObject({ versionId: offered.versionId, status: 'approved' });
    expect(await version(seeded.first, offered.versionId)).toMatchObject({
      status: 'approved',
      approvedBy: 'agent:extra-work',
    });
    expect(await jobQuote(seeded.first, jobId)).toMatchObject({
      current: { id: offered.versionId, status: 'approved' },
      held: null,
    });
    expect((await version(seeded.first, versionId)).status).toBe('superseded');
    const approved = (await eventsAbout(offered.versionId)).filter(
      (event) => event.type === 'quote.version_approved',
    );
    expect(approved).toEqual([{ type: 'quote.version_approved', actor: partyActor(customer()) }]);

    await acceptOfferedQuote(t.db, seeded.first, { versionId: offered.versionId, byPartyId: customer() });
    expect(
      (await eventsAbout(offered.versionId)).filter((event) => event.type === 'quote.version_approved'),
    ).toHaveLength(1);
  });

  it('lets the customer decline it and leaves the quote that stands', async () => {
    const { versionId, jobId } = await standingQuote();
    const offered = await approveOrEditQuote(t.db, seeded.first, {
      versionId,
      byPartyId: handyman(),
      kind: 'extra_work',
      edit: found('extra-decline', 30),
    });
    const declined = await declineOfferedQuote(t.db, seeded.first, {
      versionId: offered.versionId,
      byPartyId: customer(),
    });
    expect(declined.status).toBe('declined');
    expect((await version(seeded.first, offered.versionId)).status).toBe('declined');
    expect(await jobQuote(seeded.first, jobId)).toMatchObject({
      current: { id: versionId, status: 'approved' },
      held: null,
    });
  });

  it('approves the draft as it stands without closing an offer that is still open', async () => {
    const { versionId } = await draftedJob();
    const offered = await approveOrEditQuote(t.db, seeded.first, {
      versionId,
      byPartyId: operator(),
      kind: 'extra_work',
      edit: found('extra-open', 30),
    });
    const approved = await approveOrEditQuote(t.db, seeded.first, {
      versionId,
      byPartyId: seeded.first.parties.operator,
    });
    expect(approved).toMatchObject({ versionId, status: 'approved' });
    expect((await version(seeded.first, offered.versionId)).status).toBe('offered');
  });
});

const adjustmentsFor = (business: SeededBusiness, jobId: string) =>
  withBusiness(t.db, business, (scope) =>
    scope.tx
      .select({
        lineKey: schema.estimateAdjustments.lineKey,
        category: schema.estimateAdjustments.category,
        aiMinutes: schema.estimateAdjustments.aiMinutes,
        minutes: schema.estimateAdjustments.minutes,
        stepMinutes: schema.estimateAdjustments.stepMinutes,
        quoteVersionId: schema.estimateAdjustments.quoteVersionId,
      })
      .from(schema.estimateAdjustments)
      .where(eq(schema.estimateAdjustments.jobId, jobId)),
  );

/** A receipt photo already on the job. The file store is not built; the row is the record. */
async function fileReceipt(business: SeededBusiness, jobId: string): Promise<string> {
  const sha = (randomUUID() + randomUUID()).replaceAll('-', '');
  return withBusiness(t.db, business, async (scope) => {
    const id = randomUUID();
    await scope.tx.insert(schema.documents).values({
      id,
      businessId: scope.businessId,
      kind: 'receipt',
      storageKey: `receipt/${sha}`,
      durability: 'local_only',
      contentHash: sha,
      retentionClass: 'job_record',
      jobId,
      partyId: business.parties.contractor,
    });
    await appendEvent(scope, {
      type: 'document.recorded',
      actor: partyActor(business.parties.contractor),
      subjectId: id,
      payload: { kind: 'receipt' },
      idempotencyKey: `document.recorded:${id}`,
      jobId,
    });
    return id;
  });
}

const receiptRows = (business: SeededBusiness, documentId: string) =>
  withBusiness(t.db, business, (scope) =>
    scope.tx
      .select({
        needsCheck: schema.quoteLineMaterials.needsCheck,
        source: schema.quoteLineMaterials.source,
        name: schema.quoteLineMaterials.name,
        quantity: schema.quoteLineMaterials.quantity,
        unitCostPence: schema.quoteLineMaterials.unitCostPence,
      })
      .from(schema.quoteLineMaterials)
      .where(eq(schema.quoteLineMaterials.receiptDocumentId, documentId)),
  );

describe('calibration', () => {
  it('records a time that moved, including one that is held, and nothing when the time did not', async () => {
    const unchanged = await draftedJob();
    await approveOrEditQuote(t.db, seeded.first, {
      versionId: unchanged.versionId,
      byPartyId: seeded.first.parties.operator,
    });
    expect(await adjustmentsFor(seeded.first, unchanged.jobId)).toEqual([]);

    const stepped = await draftedJob();
    const inside = await approveOrEditQuote(t.db, seeded.first, {
      versionId: stepped.versionId,
      byPartyId: seeded.first.parties.operator,
      edit: { lines: [{ lineKey: 'line_1', minutes: 75 }] },
    });
    expect(await adjustmentsFor(seeded.first, stepped.jobId)).toEqual([
      {
        lineKey: 'line_1',
        category: 'plumbing_minor',
        aiMinutes: 60,
        minutes: 75,
        stepMinutes: 15,
        quoteVersionId: inside.versionId,
      },
    ]);

    const materials = await draftedJob();
    await approveOrEditQuote(t.db, seeded.first, {
      versionId: materials.versionId,
      byPartyId: seeded.first.parties.operator,
      edit: { lines: [{ lineKey: 'line_1', materials: [{ skuCode: 'MAT-PTFE', quantity: 1 }] }] },
    });
    expect(await adjustmentsFor(seeded.first, materials.jobId)).toEqual([]);

    const outside = await draftedJob();
    const held = await heldChange(outside.versionId, [{ lineKey: 'line_1', minutes: 90 }]);
    expect(await adjustmentsFor(seeded.first, outside.jobId)).toEqual([
      {
        lineKey: 'line_1',
        category: 'plumbing_minor',
        aiMinutes: 60,
        minutes: 90,
        stepMinutes: 15,
        quoteVersionId: held.versionId,
      },
    ]);
  });
});

describe('a receipt', () => {
  const withReceipt = (documentId: string, minutes?: number) => ({
    lines: [
      {
        lineKey: 'line_1',
        ...(minutes != null ? { minutes } : {}),
        materials: [
          { skuCode: 'MAT-TAP-CART-35', quantity: 1 },
          { name: 'Shop tape', quantity: 2, receiptUnitPence: 450, receiptDocumentId: documentId },
        ],
      },
    ],
  });

  it('is approved from the receipt and flagged for a check, and does not hold the quote', async () => {
    const { jobId, versionId } = await draftedJob();
    const documentId = await fileReceipt(seeded.first, jobId);
    const decision = await approveOrEditQuote(t.db, seeded.first, {
      versionId,
      byPartyId: seeded.first.parties.operator,
      edit: withReceipt(documentId),
    });
    expect(decision).toMatchObject({ status: 'approved', envelope: { check: 'inside', breaches: [] } });
    expect(
      await withBusiness(t.db, seeded.first, (scope) =>
        openException(scope, exceptionKey.receiptToCheck(documentId)),
      ),
    ).toMatchObject({ kind: 'receipt_to_check', jobId, context: { documentId } });
    expect(await receiptRows(seeded.first, documentId)).toEqual([
      { needsCheck: true, source: 'receipt', name: 'Shop tape', quantity: 2, unitCostPence: 450 },
    ]);
    const held = await withBusiness(t.db, seeded.first, listHeldQuoteVersions);
    expect(held.map((item) => item.id)).not.toContain(decision.versionId);
    const line = (await version(seeded.first, decision.versionId)).lines[0];
    expect(line?.materials).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ skuCode: 'MAT-TAP-CART-35', quantity: 1, receiptDocumentId: null }),
        expect.objectContaining({
          skuCode: null,
          name: 'Shop tape',
          quantity: 2,
          unitCostPence: 450,
          receiptDocumentId: documentId,
        }),
      ]),
    );
  });

  it('refuses a receipt photo that is not on this job', async () => {
    const { versionId } = await draftedJob();
    await expect(
      approveOrEditQuote(t.db, seeded.first, {
        versionId,
        byPartyId: seeded.first.parties.operator,
        edit: withReceipt(randomUUID()),
      }),
    ).rejects.toBeInstanceOf(QuoteEditRejectedError);
  });

  it('keeps the flag when the quote is held for Ben and he later approves it', async () => {
    const { jobId, versionId } = await draftedJob();
    const documentId = await fileReceipt(seeded.first, jobId);
    const held = await heldChange(versionId, withReceipt(documentId, 90).lines);
    expect(
      await withBusiness(t.db, seeded.first, (scope) =>
        openException(scope, exceptionKey.receiptToCheck(documentId)),
      ),
    ).toBeNull();
    expect(await receiptRows(seeded.first, documentId)).toEqual([
      { needsCheck: true, source: 'receipt', name: 'Shop tape', quantity: 2, unitCostPence: 450 },
    ]);
    const decision = await decideHeldQuote(t.db, seeded.first, {
      versionId: held.versionId,
      byPartyId: seeded.first.parties.operator,
      decision: 'approve',
    });
    expect(decision).toMatchObject({ status: 'approved', versionId: held.versionId });
    expect(
      await withBusiness(t.db, seeded.first, (scope) =>
        openException(scope, exceptionKey.receiptToCheck(documentId)),
      ),
    ).toMatchObject({ kind: 'receipt_to_check', jobId });
    expect((await version(seeded.first, held.versionId)).status).toBe('approved');
    expect(await receiptRows(seeded.first, documentId)).toEqual([
      { needsCheck: true, source: 'receipt', name: 'Shop tape', quantity: 2, unitCostPence: 450 },
    ]);
  });
});

/** Providers on which every channel fails its next send to the first business's customer. */
function everyChannelDown() {
  const down = createFakeProviders('down-');
  const failing =
    <T extends { to: string }, R>(channel: 'whatsapp' | 'sms', send: (m: T) => Promise<R>) =>
    (message: T) => {
      down.messaging.failNext(channel, message.to, 30008);
      return send(message);
    };
  down.messaging.sendWhatsApp = failing('whatsapp', down.messaging.sendWhatsApp);
  down.messaging.sendSms = failing('sms', down.messaging.sendSms);
  down.email.failNext(seeded.first.customerEmail);
  return down;
}

describe('sending the approved quote', () => {
  it('preserves free-text quote delivery within an open WhatsApp session', async () => {
    const { jobId, quoteId, versionId: draftId } = await draftedJob();
    expect(await withBusiness(t.db, seeded.first, (scope) => lastSentQuote(scope, quoteId))).toBeNull();
    const { versionId } = await approveOrEditQuote(t.db, seeded.first, {
      versionId: draftId,
      byPartyId: seeded.first.parties.operator,
    });
    expect(await withBusiness(t.db, seeded.first, (scope) => lastSentQuote(scope, quoteId))).toBeNull();
    const providers = createFakeProviders('session-quote-');
    expect(
      await deliverApprovedQuote(t.db, seeded.first, {
        providers,
        jobId,
        quoteId,
        versionId,
        publicSiteOrigin: 'https://quotes.example.invalid',
        now: new Date(),
      }),
    ).toBe(true);
    expect(await withBusiness(t.db, seeded.first, (scope) => lastSentQuote(scope, quoteId))).toMatchObject({
      id: versionId,
    });
    expect(await withBusiness(t.db, seeded.second, (scope) => lastSentQuote(scope, quoteId))).toBeNull();
    const wire = providers.messaging.sent[0];
    expect(wire).toMatchObject({
      channel: 'whatsapp',
      body: expect.stringMatching(/\n👉 See your quote: https:\/\/quotes\.example\.invalid\/q\//),
    });
    expect(wire).not.toHaveProperty('template');
  });

  /**
   * An instant version approved and sent inside her window, its words written by `compose`, with the
   * desk's `answer` on the turn where one rides.
   */
  const sendInstant = async (compose?: (facts: QuoteMessageFacts) => Promise<string>, answer?: string) => {
    const { jobId, quoteId, versionId: draftId } = await draftedJob();
    await withBusiness(t.db, seeded.first, (scope) =>
      overrideInstantPrice(scope, { jobId, instant: true, by: TEST }),
    );
    const { versionId } = await approveOrEditQuote(t.db, seeded.first, {
      versionId: draftId,
      byPartyId: seeded.first.parties.operator,
    });
    const providers = createFakeProviders('instant-quote-');
    const facts: QuoteMessageFacts[] = [];
    const delivered = await deliverQuoteNow(t.db, seeded.first, {
      providers,
      jobId,
      quoteId,
      versionId,
      publicSiteOrigin: 'https://quotes.example.invalid',
      now: new Date(),
      ...(answer ? { answer } : {}),
      ...(compose
        ? {
            compose: (f: QuoteMessageFacts) => {
              facts.push(f);
              return compose(f);
            },
          }
        : {}),
    });
    const wire = providers.messaging.sent[0] as { body: string; template?: unknown };
    return { wire, facts, delivered };
  };

  it("sends the composer's words inside her window, from the facts with no price (the founder, 26 Nov 2026)", async () => {
    const { wire, facts, delivered } = await sendInstant(
      async (f) =>
        `Hi ${f.firstName} 👋\n\nComposed words.\n\n👉 See your quote: ${f.link}\n\nHandy Services`,
    );
    expect(facts[0]).toMatchObject({ job: 'tap and shelves', instant: true, updated: false, callLine: null });
    // The writer reads the chat inside her window (the captain, 4 Dec 2026), oldest first, and is told
    // we have already written to her.
    // (The seed's two turns share one timestamp, so only their presence is asserted.)
    expect(facts[0]).toMatchObject({ greeted: true });
    expect(facts[0]!.chat).toHaveLength(2);
    expect(facts[0]!.chat).toEqual(
      expect.arrayContaining([
        { from: 'customer', text: 'Hi, my kitchen tap is dripping. Can you take a look?' },
        { from: 'handy', text: 'Thanks for getting in touch. Is it dripping from the spout or the base?' },
      ]),
    );
    expect(wire.template).toBeUndefined();
    expect(wire.body).toMatch(
      /^Hi \S+ 👋\n\nComposed words\.\n\n👉 See your quote: https:\/\/quotes\.example\.invalid\/q\/\S+\n\nHandy Services$/,
    );
    expect(delivered).toMatchObject({ outcome: 'sent', sent: { body: wire.body } });
  });

  // Ruling 140's guarantee row, asked about on the turn the quote goes: the desk's answer rides in the
  // message, and the composer has the approved words it must keep as written, within 12 months.
  it("hands the composer the business's approved words with the desk's answer", async () => {
    const guarantee = await withBusiness(t.db, seeded.first, async (scope) => {
      const entry = (await listKnowledgeBase(scope)).find((e) => e.key === 'guarantee')!;
      if (entry.factCheck === 'needed') await markKnowledgeFactChecked(scope, entry.id, TEST);
      await approveKnowledgeEntry(scope, entry.id, entry.draft!, TEST, () => true);
      return entry.draft!.words;
    });
    const compose = async (f: QuoteMessageFacts) =>
      `Hi ${f.firstName} 👋\n\n${f.answer}\n\n👉 See your quote: ${f.link}\n\nHandy Services`;
    const { facts } = await sendInstant(compose, guarantee);
    expect(facts[0]).toMatchObject({ answer: guarantee, approvedWords: expect.arrayContaining([guarantee]) });
  });

  // The captain, 4 Dec 2026: the writer follows the chat inside her 24 hours, and no other.
  const chatOf = async (
    partyId: string,
    script: (turn: (body: string, hours: number, o?: TurnOptions) => Promise<void>) => Promise<void>,
  ) => {
    const now = new Date();
    const ago = (hours: number) => new Date(now.getTime() - hours * 3_600_000);
    const business = seeded.first;
    const read = await withBusiness(t.db, business, async (scope) => {
      const conversationId = randomUUID();
      await scope.tx.insert(schema.conversations).values({
        id: conversationId,
        businessId: scope.businessId,
        partyId,
        jobId: business.jobId,
      });
      await appendEvent(scope, {
        type: 'conversation.opened',
        actor: TEST,
        subjectId: conversationId,
        payload: { partyId },
        idempotencyKey: `test:chat:${conversationId}`,
      });
      const turn = async (body: string, hours: number, o: TurnOptions = {}) => {
        const id = randomUUID();
        const direction = o.direction ?? 'inbound';
        const channel = o.channel ?? 'whatsapp';
        await scope.tx.insert(schema.turns).values({
          id,
          businessId: scope.businessId,
          conversationId,
          direction,
          channel,
          status: o.status ?? (direction === 'inbound' ? 'received' : 'sent'),
          body,
          approver: direction === 'outbound' ? `party:${business.parties.operator}` : null,
          retentionClass: 'conversation',
          jobId: business.jobId,
          occurredAt: ago(hours),
        });
        await appendEvent(scope, {
          type: 'turn.recorded',
          actor: TEST,
          subjectId: id,
          payload: { conversationId, direction, channel, jobId: business.jobId },
          idempotencyKey: `test:chat-turn:${id}`,
        });
      };
      await script(turn);
      return recentChat(scope, conversationId, now);
    });
    return read;
  };

  type TurnOptions = {
    direction?: 'inbound' | 'outbound';
    channel?: 'whatsapp' | 'sms';
    status?: 'received' | 'sent' | 'failed';
  };

  it('reads only the WhatsApp chat of the last 24 hours, oldest first, without quote links or failed sends', async () => {
    const { chat } = await chatOf(seeded.first.parties.landlordAgent, async (turn) => {
      await turn('Too old, a day and a bit ago', 25);
      await turn('By text, not the window channel', 5, { channel: 'sms' });
      await turn('Never reached her', 4, { direction: 'outbound', status: 'failed' });
      await turn('Your quote is here https://quotes.example.invalid/q/abc', 3, { direction: 'outbound' });
      await turn('Hello, a question', 2);
      await turn('Of course, go on', 1.5, { direction: 'outbound' });
    });
    expect(chat).toEqual([
      { from: 'customer', text: 'Hello, a question' },
      { from: 'handy', text: 'Of course, go on' },
    ]);
  });

  it('counts a message of ours that carries the quote link as greeting her, though it stays out of the chat', async () => {
    const { chat, greeted } = await chatOf(seeded.first.parties.landlordAgent, async (turn) => {
      await turn('Your quote is here https://quotes.example.invalid/q/abc', 2, { direction: 'outbound' });
    });
    expect(chat).toEqual([]);
    expect(greeted).toBe(true);
  });

  it('keeps the newest 8 messages of the window, oldest first', async () => {
    const { chat } = await chatOf(seeded.first.parties.tenant, async (turn) => {
      for (let i = 1; i <= 9; i += 1) await turn(`Message ${i}`, 10 - i);
    });
    expect(chat.map((line) => line.text)).toEqual(Array.from({ length: 8 }, (_, i) => `Message ${i + 2}`));
  });

  it('sends the short fixed message when the composer fails, is not wired, or drops the link', async () => {
    // The test customer has heard from us already, so the words carry on from the chat (HAO-746).
    const short = new RegExp(
      `^Thanks \\S+, your quote is ready\\.\\n\\n👉 See your quote: https://quotes\\.example\\.invalid/q/\\S+\\n\\n${QUOTE_QUESTIONS_LINE}$`,
    );
    expect((await sendInstant(() => Promise.reject(new Error('402')))).wire.body).toMatch(short);
    expect((await sendInstant()).wire.body).toMatch(short);
    expect((await sendInstant(async () => 'Hi 👋 your quote is ready. Handy Services')).wire.body).toMatch(
      short,
    );
  });

  describe('outside her WhatsApp window', () => {
    const SID = `HX${'7'.repeat(32)}`;
    const later = () => new Date(Date.now() + 25 * 3_600_000);
    const approve = (value: Record<string, unknown>) =>
      withBusiness(t.db, seeded.first, (scope) =>
        writeSetting(scope, { key: APPROVED_TEMPLATE_SETTING, value, by: TEST }),
      );
    const deliver = async (instant: boolean) => {
      const { jobId, quoteId, versionId: draftId } = await draftedJob();
      if (instant)
        await withBusiness(t.db, seeded.first, (scope) =>
          overrideInstantPrice(scope, { jobId, instant: true, by: TEST }),
        );
      const { versionId } = await approveOrEditQuote(t.db, seeded.first, {
        versionId: draftId,
        byPartyId: seeded.first.parties.operator,
      });
      const providers = createFakeProviders('shut-quote-');
      await deliverApprovedQuote(t.db, seeded.first, {
        providers,
        jobId,
        quoteId,
        versionId,
        publicSiteOrigin: 'https://quotes.example.invalid',
        now: later(),
      });
      const [token] = await t.admin<{ token: string }>(
        `select token from quote_links where business_id = $1 and quote_id = $2`,
        [seeded.first.businessId, quoteId],
      );
      return {
        wire: providers.messaging.sent[0] as {
          channel: string;
          body: string;
          template?: { id: string; variables: Record<string, string> };
        },
        token: token!.token,
      };
    };

    it('sends the quote-ready template with the job and the link token once it is approved', async () => {
      await approve({ [QUOTE_READY_TEMPLATE]: { approved: true, id: SID } });
      const { wire, token } = await deliver(true);
      expect(wire.channel).toBe('whatsapp');
      expect(wire.template).toEqual({
        id: SID,
        variables: { '1': expect.any(String), '2': 'tap and shelves', '3': token },
      });
      expect(wire.body).toMatch(
        /^Hi \S+, your quote for tap and shelves is ready\. Everything is on the link, the itemised price and the booking\. Any questions, just reply here\.$/,
      );
      await approve({});
    });

    it('falls back to the approved quote-ready link template while the new one waits on Meta', async () => {
      const { wire } = await deliver(true);
      expect(wire.template?.id).toBe(APPROVED_TEMPLATES.quote_ready_link!.id);
      expect(wire.body).toMatch(/^Hi [^,]+, your quote is ready\. Everything is on the link/);
    });

    // HAO-651: the captain wants the quote to greet by name, and a greeting uses the first name only.
    it('greets by the first name only in the fallback quote-ready template', async () => {
      const customer = seeded.first.parties.customer;
      const name = (value: string) =>
        withBusiness(t.db, seeded.first, (scope) =>
          confirmPartyName(scope, {
            partyId: customer,
            name: value,
            by: TEST,
            idempotencyKey: `test-name:${value}`,
          }),
        );
      const [before] = await t.admin<{ display_name: string }>(
        `select display_name from parties where id = $1`,
        [customer],
      );
      await name('Karen Doyle');
      try {
        const { wire } = await deliver(true);
        expect(wire.template?.id).toBe(APPROVED_TEMPLATES.quote_ready_link!.id);
        expect(wire.template?.variables['1']).toBe('Karen');
      } finally {
        await name(before!.display_name);
      }
    });

    it('never sends the instant-price template for a quote without an instant price', async () => {
      await approve({ [QUOTE_READY_TEMPLATE]: { approved: true, id: SID } });
      const { wire } = await deliver(false);
      expect(wire.template?.id).toBe(APPROVED_TEMPLATES.quote_ready_link!.id);
      await approve({});
    });
  });

  const sendWithCallRules = async (threshold: number, line: boolean) => {
    await withBusiness(t.db, seeded.first, async (scope) => {
      await writeSetting(scope, { key: 'calls.offer_threshold_pence', value: threshold, by: TEST });
      await writeSetting(scope, { key: 'calls.quote_call_line', value: line, by: TEST });
    });
    const { jobId, quoteId, versionId: draftId } = await draftedJob();
    const { versionId } = await approveOrEditQuote(t.db, seeded.first, {
      versionId: draftId,
      byPartyId: seeded.first.parties.operator,
    });
    const total = (await version(seeded.first, versionId)).totalPence;
    const providers = createFakeProviders('session-quote-');
    await deliverApprovedQuote(t.db, seeded.first, {
      providers,
      jobId,
      quoteId,
      versionId,
      publicSiteOrigin: 'https://quotes.example.invalid',
      now: new Date(),
    });
    return { total, body: (providers.messaging.sent[0] as { body: string }).body };
  };

  it('offers a call on a quote at or over the threshold, while the house rules say so (D4)', async () => {
    const send = sendWithCallRules;
    const low = await send(10_000, true);
    expect(low.total).toBeGreaterThanOrEqual(10_000);
    expect(low.body).toContain(`${QUOTE_CALL_LINE}\n\n${QUOTE_QUESTIONS_LINE}`);
    expect(low.body).not.toMatch(/£/);
    const high = await send(200_000, true);
    expect(high.total).toBeLessThan(200_000);
    expect(high.body).not.toContain(QUOTE_CALL_LINE);
    expect(high.body.endsWith(QUOTE_QUESTIONS_LINE)).toBe(true);
    expect((await send(10_000, false)).body).not.toContain(QUOTE_CALL_LINE);
  });

  it('offers the call by the price shown: £204 is shown as £199, under a £200 threshold', async () => {
    // The thresholds are whole £50 steps from £100. The drafted job's stored total is £204, its page shows £199.
    const under = await sendWithCallRules(15_000, true);
    expect(under.total).toBe(20_400);
    expect(under.body).toContain(QUOTE_CALL_LINE);
    expect((await sendWithCallRules(20_000, true)).body).not.toContain(QUOTE_CALL_LINE);
  });

  it('picks up from a call only while it is recent: one two weeks old is not "good to speak with you", and still offers no call (HAO-681 fault 2)', async () => {
    await withBusiness(t.db, seeded.second, async (scope) => {
      await writeSetting(scope, { key: 'calls.offer_threshold_pence', value: 10_000, by: TEST });
      await writeSetting(scope, { key: 'calls.quote_call_line', value: true, by: TEST });
    });
    // Mid-chat the fixed words never mention a call, so this reads what the message's writer is told:
    // `spoke` is what has it open "good to speak with you".
    const toldAfterCall = async (daysAgo: number) => {
      const { jobId, quoteId, versionId: draftId } = await draftedJob(seeded.second);
      const { versionId } = await approveOrEditQuote(t.db, seeded.second, {
        versionId: draftId,
        byPartyId: seeded.second.parties.operator,
      });
      await withBusiness(t.db, seeded.second, async (scope) => {
        const [job] = await scope.tx
          .select({ customerPartyId: schema.jobs.customerPartyId })
          .from(schema.jobs)
          .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
        await recordCall(scope, job!.customerPartyId, 120, new Date(Date.now() - daysAgo * 24 * 3_600_000));
      });
      const composed: QuoteMessageFacts[] = [];
      await deliverApprovedQuote(t.db, seeded.second, {
        providers: createFakeProviders('session-quote-'),
        jobId,
        quoteId,
        versionId,
        publicSiteOrigin: 'https://quotes.example.invalid',
        now: new Date(),
        compose: async (facts: QuoteMessageFacts) => {
          composed.push(facts);
          return `Composed for WhatsApp: ${facts.link}`;
        },
      });
      expect(composed).toHaveLength(1);
      return composed[0]!;
    };
    const weeksAgo = await toldAfterCall(14);
    expect(weeksAgo.spoke ?? false).toBe(false);
    expect(weeksAgo.callLine).toBeNull();
    // The customer is the same, so the call two weeks ago stays on her record beside this one.
    const daysAgo = await toldAfterCall(2);
    expect(daysAgo.spoke).toBe(true);
    expect(daysAgo.callLine).toBeNull();
  });

  it('picks up from an earlier call, and offers none, for a customer who has spoken to us for 20 seconds or more', async () => {
    const send = async (seconds: number | null, threshold: number) => {
      await withBusiness(t.db, seeded.first, (scope) =>
        writeSetting(scope, { key: 'calls.offer_threshold_pence', value: threshold, by: TEST }),
      );
      await withBusiness(t.db, seeded.first, (scope) =>
        writeSetting(scope, { key: 'calls.quote_call_line', value: true, by: TEST }),
      );
      const { jobId, quoteId, versionId: draftId } = await draftedJob();
      const { versionId } = await approveOrEditQuote(t.db, seeded.first, {
        versionId: draftId,
        byPartyId: seeded.first.parties.operator,
      });
      if (seconds !== null)
        await withBusiness(t.db, seeded.first, async (scope) => {
          const [job] = await scope.tx
            .select({ customerPartyId: schema.jobs.customerPartyId })
            .from(schema.jobs)
            .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
          await recordCall(scope, job!.customerPartyId, seconds);
        });
      const providers = createFakeProviders('session-quote-');
      await deliverApprovedQuote(t.db, seeded.first, {
        providers,
        jobId,
        quoteId,
        versionId,
        publicSiteOrigin: 'https://quotes.example.invalid',
        now: new Date(),
      });
      return (providers.messaging.sent[0] as { body: string }).body;
    };
    // A call that did not connect for long is not a conversation.
    const brief = await send(19, 10_000);
    expect(brief).not.toContain(QUOTE_SPOKE_LINE);
    expect(brief).toContain(QUOTE_CALL_LINE);
    // The customer is the same on each, so the call that connected stays on the record.
    const spoke = await send(20, 10_000);
    expect(spoke).not.toContain(QUOTE_CALL_LINE);
    // She has heard from us already, so the message carries on from the chat and says nothing of the call.
    expect(spoke).not.toContain(QUOTE_SPOKE_LINE);
    expect(await send(null, 200_000)).not.toContain(QUOTE_SPOKE_LINE);
  });

  it('queues the link again when it does not go, and the retry sends it once under a fresh key', async () => {
    const { jobId, quoteId, versionId: draftId } = await draftedJob();
    const { versionId } = await approveOrEditQuote(t.db, seeded.first, {
      versionId: draftId,
      byPartyId: seeded.first.parties.operator,
    });
    const input = { jobId, quoteId, versionId, publicSiteOrigin: 'https://quotes.example.invalid' };
    expect(
      await deliverApprovedQuote(t.db, seeded.first, {
        ...input,
        providers: everyChannelDown(),
        now: new Date(),
      }),
    ).toBe(false);
    expect(await withBusiness(t.db, seeded.first, (scope) => lastSentQuote(scope, quoteId))).toBeNull();
    const queued = await t.admin<{ payload: unknown }>(
      `select payload from queue.jobs where type = 'quote.send_link' and dedupe_key = $1`,
      [`quote.send_link:${versionId}`],
    );
    expect(queued.map((row) => row.payload)).toEqual([{ jobId, quoteId, versionId }]);

    const up = createFakeProviders('up-');
    expect(
      await retryApprovedQuoteLink(t.db, seeded.first, { ...input, providers: up, now: new Date() }),
    ).toBe('sent');
    expect(up.messaging.sent).toEqual([
      expect.objectContaining({
        body: expect.stringMatching(/\n👉 See your quote: https:\/\/quotes\.example\.invalid\/q\//),
      }),
    ]);
    // Read as sent wherever a sent link is read, and never sent twice.
    expect(await withBusiness(t.db, seeded.first, (scope) => lastSentQuote(scope, quoteId))).toMatchObject({
      id: versionId,
    });
    expect(
      await retryApprovedQuoteLink(t.db, seeded.first, { ...input, providers: up, now: new Date() }),
    ).toBe('sent');
    expect(await deliverApprovedQuote(t.db, seeded.first, { ...input, providers: up, now: new Date() })).toBe(
      true,
    );
    expect(up.messaging.sent).toHaveLength(1);
  });

  // Intent (a reported defect: a queued send had fewer keys than its job has tries, so a provider
  // refusing sends for longer than its first few tries left the later ones nothing to send with).
  // Twilio is suspended and the customer's email refuses the link too, so nothing carries it.
  describe('while every channel refuses the link until the last try of a queued retry', () => {
    const tries = queueMaxAttempts('quote.send_link');
    const LINK = /\n👉 See your quote: https:\/\/quotes\.example\.invalid\/q\//;
    async function approvedLink() {
      const { jobId, quoteId, versionId: draftId } = await draftedJob();
      const { versionId } = await approveOrEditQuote(t.db, seeded.first, {
        versionId: draftId,
        byPartyId: seeded.first.parties.operator,
      });
      return { jobId, quoteId, versionId, publicSiteOrigin: 'https://quotes.example.invalid' };
    }
    const emailRefused = (providers: ReturnType<typeof createFakeProviders>) => {
      providers.email.failNext(seeded.first.customerEmail);
      return providers;
    };

    it('goes on the last try of the retry queued when the first try failed', async () => {
      const input = await approvedLink();
      let tried = 0;
      const linked = await triedThroughSuspension(1 + tries, async (suspended) => {
        const providers = emailRefused(suspended);
        return tried++ === 0
          ? (await deliverQuoteNow(t.db, seeded.first, { ...input, providers, now: new Date() })).outcome
          : retryApprovedQuoteLink(t.db, seeded.first, { ...input, providers, now: new Date() });
      });
      expect(linked.outcomes).toEqual([...Array<string>(tries).fill('retry'), 'sent']);
      expect(linked.sent).toEqual([expect.objectContaining({ body: expect.stringMatching(LINK) })]);
    });

    it('goes on the last try of the retry a press queues, after the first retry ran out', async () => {
      const input = await approvedLink();
      let tried = 0;
      const linked = await triedThroughSuspension(2 * (1 + tries), async (suspended) => {
        const providers = emailRefused(suspended);
        const now = new Date();
        const at = tried++;
        if (at === 0)
          return (await deliverQuoteNow(t.db, seeded.first, { ...input, providers, now })).outcome;
        if (at <= tries) return retryApprovedQuoteLink(t.db, seeded.first, { ...input, providers, now });
        if (at === tries + 1)
          return (await sendQuoteLinkAgain(t.db, seeded.first, { ...input, providers, now })).outcome;
        return retryApprovedQuoteLink(t.db, seeded.first, { ...input, again: true, providers, now });
      });
      expect(linked.outcomes).toEqual([...Array<string>(2 * tries + 1).fill('retry'), 'sent']);
      expect(linked.sent).toEqual([expect.objectContaining({ body: expect.stringMatching(LINK) })]);
    });
  });

  it('does not retry a link for a version nobody approved', async () => {
    const { jobId, quoteId, versionId } = await draftedJob();
    const providers = createFakeProviders();
    expect(
      await retryApprovedQuoteLink(t.db, seeded.first, {
        providers,
        jobId,
        quoteId,
        versionId,
        publicSiteOrigin: 'https://quotes.example.invalid',
      }),
    ).toBe('not_sendable');
    expect(providers.messaging.sent).toEqual([]);
  });

  it('refuses delivery of a version nobody approved, whoever asks (WP5, non-negotiable 3)', async () => {
    const { jobId, quoteId, versionId } = await draftedJob();
    const providers = createFakeProviders();
    expect(
      await deliverApprovedQuote(t.db, seeded.first, {
        providers,
        jobId,
        quoteId,
        versionId,
        publicSiteOrigin: 'https://quotes.example.invalid',
      }),
    ).toBe(false);
    expect(providers.messaging.sent).toEqual([]);
  });

  it('refuses delivery with no public origin and creates no quote token', async () => {
    const { jobId, quoteId, versionId } = await draftedJob();
    await approveOrEditQuote(t.db, seeded.first, { versionId, byPartyId: seeded.first.parties.operator });
    const providers = createFakeProviders();
    expect(await deliverApprovedQuote(t.db, seeded.first, { providers, jobId, quoteId, versionId })).toBe(
      false,
    );
    expect(providers.messaging.sent).toEqual([]);
    expect(providers.email.sent).toEqual([]);
    const links = await withBusiness(t.db, seeded.first, (scope) =>
      scope.tx
        .select()
        .from(schema.quoteLinks)
        .where(
          and(eq(schema.quoteLinks.businessId, scope.businessId), eq(schema.quoteLinks.quoteId, quoteId)),
        ),
    );
    expect(links).toHaveLength(0);
  });

  it('builds links only from explicit public origins', () => {
    expect(quoteLink('token', 'https://quotes.example.invalid/')).toBe(
      'https://quotes.example.invalid/q/token',
    );
    for (const origin of [
      '',
      'javascript:alert(1)',
      'https://quotes.example.invalid/path',
      'https://user:password@quotes.example.invalid',
    ])
      expect(() => quoteLink('token', origin)).toThrow();
  });

  it('sends the approved link template when WhatsApp is shut, with no price, and only once', async () => {
    const { jobId, quoteId, versionId } = await draftedJob();
    const decision = await approveOrEditQuote(t.db, seeded.first, {
      versionId,
      byPartyId: seeded.first.parties.operator,
    });
    const providers = createFakeProviders();
    const input = {
      publicSiteOrigin: 'https://quotes.example.invalid',
      providers,
      now: new Date(Date.now() + 48 * 60 * 60 * 1000),
      quoteId,
      versionId: decision.versionId,
      jobId,
    };
    expect(await deliverApprovedQuote(t.db, seeded.first, input)).toBe(true);
    expect(providers.messaging.sent).toHaveLength(1);
    expect(providers.email.sent).toHaveLength(0);
    const [link] = await withBusiness(t.db, seeded.first, (scope) =>
      scope.tx
        .select({ token: schema.quoteLinks.token })
        .from(schema.quoteLinks)
        .where(
          and(eq(schema.quoteLinks.businessId, scope.businessId), eq(schema.quoteLinks.quoteId, quoteId)),
        ),
    );
    expect(providers.messaging.sent[0]).toMatchObject({
      template: {
        id: 'HXe181e8dc98db5977824e58d7190b7af1',
        variables: { '2': quoteLink(link!.token, 'https://quotes.example.invalid') },
      },
    });
    expect(JSON.stringify(providers.email.sent)).not.toMatch(/£/);
    expect(await deliverApprovedQuote(t.db, seeded.first, input)).toBe(true);
    expect(providers.email.sent).toHaveLength(0);
    expect(providers.messaging.sent).toHaveLength(1);
  });
});

// A job whose quote has gone to the customer is quoted until the customer accepts it: the desk's job
// card, its board and All jobs read the stage.
describe('the job’s stage once its quote has gone', () => {
  const ORIGIN = 'https://quotes.example.invalid';
  const approvedJob = async () => {
    const { jobId, quoteId, versionId: draftId } = await draftedJob();
    const { versionId } = await approveOrEditQuote(t.db, seeded.first, {
      versionId: draftId,
      byPartyId: seeded.first.parties.operator,
    });
    return { jobId, quoteId, versionId, publicSiteOrigin: ORIGIN };
  };
  const stageOf = async (jobId: string) =>
    (await t.admin<{ stage: string }>(`select stage from jobs where id = $1`, [jobId]))[0]?.stage;
  const stageMoves = (jobId: string) =>
    t.admin<{ actor: string; payload: unknown }>(
      `select actor, payload from events where subject_id = $1 and type = 'job.stage_changed' order by seq`,
      [jobId],
    );
  /** The link recorded as gone with the job left at scoping, as every link sent before this move was. */
  const linkWentAtScoping = async (jobId: string, versionId: string) => {
    const customer = seeded.first.parties.customer;
    const sent = await sendMessage(
      t.db,
      seeded.first,
      {
        preparedThrough: await withBusiness(t.db, seeded.first, (scope) =>
          customerInputSequence(scope, customer),
        ),
        sender: 'system.quote',
        approver: systemActor('quote'),
        toPartyId: customer,
        channel: 'whatsapp',
        body: `Your quote: ${ORIGIN}/q/test-token`,
        idempotencyKey: `quote.link:${versionId}`,
        jobId,
      },
      { providers: createFakeProviders(`earlier-${versionId}-`) },
    );
    expect(sent.outcome).toBe('sent');
    expect(await stageOf(jobId)).toBe('scoping');
  };

  it('moves the job from scoping to quoted when the link goes, and not while it has not', async () => {
    const input = await approvedJob();
    expect(
      await deliverApprovedQuote(t.db, seeded.first, {
        ...input,
        providers: everyChannelDown(),
        now: new Date(),
      }),
    ).toBe(false);
    expect(await stageOf(input.jobId)).toBe('scoping');

    expect(
      await retryApprovedQuoteLink(t.db, seeded.first, {
        ...input,
        providers: createFakeProviders('quoted-'),
        now: new Date(),
      }),
    ).toBe('sent');
    expect(await stageOf(input.jobId)).toBe('quoted');
    expect(await stageMoves(input.jobId)).toEqual([
      {
        actor: 'system:quote',
        payload: { from: 'scoping', to: 'quoted', evidence: `quote_version:${input.versionId}` },
      },
    ]);
  });

  it('never moves a paid job back, when the queued send of its link runs after she paid', async () => {
    const input = await approvedJob();
    await linkWentAtScoping(input.jobId, input.versionId);
    await withBusiness(t.db, seeded.first, (scope) =>
      transitionJobStage(scope, {
        jobId: input.jobId,
        to: 'accepted',
        by: systemActor('payments'),
        evidence: `payment:${randomUUID()}`,
      }),
    );
    expect(
      await retryApprovedQuoteLink(t.db, seeded.first, {
        ...input,
        providers: createFakeProviders('paid-'),
        now: new Date(),
      }),
    ).toBe('sent');
    expect(await stageOf(input.jobId)).toBe('accepted');
  });

  it('moves a job sent its quote before this, on the deploy, and leaves one whose quote never went', async () => {
    const earlier = await approvedJob();
    await linkWentAtScoping(earlier.jobId, earlier.versionId);
    const unsent = await approvedJob();

    await withBusiness(t.db, seeded.first, backfillQuotedStages);
    expect(await stageOf(earlier.jobId)).toBe('quoted');
    expect(await stageMoves(earlier.jobId)).toEqual([
      {
        actor: 'system:quoted-stage-backfill',
        payload: { from: 'scoping', to: 'quoted', evidence: `quote_version:${earlier.versionId}` },
      },
    ]);
    expect(await stageOf(unsent.jobId)).toBe('scoping');

    await withBusiness(t.db, seeded.first, backfillQuotedStages);
    expect(await stageMoves(earlier.jobId)).toHaveLength(1);
  });
});

describe('sending the approved quote where WhatsApp cannot take it', () => {
  const ORIGIN = 'https://quotes.example.invalid';
  const business = () => seeded.first;
  let serial = 600;

  /** A customer of the test's own, so a refusal of her number reaches no other test. */
  async function customerWho(wrote: 'whatsapp' | 'sms' | null) {
    const phone = wrote ? `+447700900${serial++}` : null;
    const email = `quote.customer${serial++}@example.invalid`;
    let partyId: string;
    if (phone && wrote) {
      const arrived = await receiveMessage(
        t.db,
        business(),
        {
          channel: wrote,
          from: wrote === 'whatsapp' ? `whatsapp:${phone}` : phone,
          to: wrote === 'whatsapp' ? `whatsapp:${business().businessPhone}` : business().businessPhone,
          body: 'Can you fix my tap?',
          providerMessageId: randomUUID(),
        },
        { now: () => new Date() },
      );
      if (arrived.outcome !== 'recorded') throw new Error(arrived.outcome);
      partyId = arrived.partyId;
    } else
      partyId = await withBusiness(t.db, business(), (scope) =>
        createParty(scope, { displayName: 'Test Person', createdFrom: 'staff', by: TEST }),
      );
    await withBusiness(t.db, business(), (scope) =>
      addIdentifier(scope, { partyId, address: { kind: 'email', value: email }, source: 'staff', by: TEST }),
    );
    return { partyId, phone: phone!, email };
  }

  /** Her job's quote, approved and ready to send, with every send recorded by one set of fakes. */
  async function approvedFor(customerPartyId: string, job: { title?: string; instant?: boolean } = {}) {
    const drafted = await draftedJob(business(), goodModel(), { customerPartyId, title: job.title });
    const { jobId, quoteId } = drafted;
    if (job.instant)
      await withBusiness(t.db, business(), (scope) =>
        overrideInstantPrice(scope, { jobId, instant: true, by: TEST }),
      );
    const { versionId } = await approveOrEditQuote(t.db, business(), {
      versionId: drafted.versionId,
      byPartyId: business().parties.operator,
    });
    const providers = createFakeProviders(`reach-${serial++}-`);
    const composed: QuoteMessageFacts[] = [];
    const input = {
      providers,
      jobId,
      quoteId,
      versionId,
      publicSiteOrigin: ORIGIN,
      compose: async (facts: QuoteMessageFacts) => {
        composed.push(facts);
        return `Composed for WhatsApp: *${facts.link}*`;
      },
    };
    const link = async () => {
      const [row] = await t.admin<{ token: string }>(
        `select token from quote_links where business_id = $1 and quote_id = $2`,
        [business().businessId, quoteId],
      );
      return `${ORIGIN}/q/${row!.token}`;
    };
    const wires = () => providers.messaging.sent.map((m) => [m.channel, m.body]);
    const unsent = () =>
      t.admin(
        `select e.public_key from exceptions e where e.business_id = $1 and e.job_id = $2
         and e.reason = 'message_unsent' and e.resolved_at is null`,
        [business().businessId, jobId],
      );
    return {
      input,
      versionId,
      providers,
      composed,
      link,
      wires,
      unsent,
      deliver: () => deliverQuoteNow(t.db, business(), { ...input, now: new Date() }),
      retry: () => retryApprovedQuoteLink(t.db, business(), { ...input, now: new Date() }),
    };
  }

  /** `quote_ready_link` as a text to someone whose name nobody knows. */
  const quoteText = (link: string) =>
    `Hi there, your quote is ready. Everything is on the link, the itemised price and the booking: ${link}. Any questions, just reply here.`;

  /** Intent: a customer who texts gets her quote link by SMS, as approved fixed copy (ruling 34). */
  it('texts the approved quote-ready words to a customer who texts, never composed ones', async () => {
    const her = await customerWho('sms');
    const quote = await approvedFor(her.partyId);
    expect(await quote.deliver()).toMatchObject({ outcome: 'sent' });
    expect(quote.wires()).toEqual([['sms', quoteText(await quote.link())]]);
    expect(quote.providers.email.sent).toEqual([]);
    expect(quote.composed).toEqual([]);
  });

  /**
   * Intent: the quote link goes by SMS as approved fixed copy, which holds for a job named at more
   * length than approved copy takes in one slot.
   */
  it('texts an instant quote whose job name is too long for approved copy, leaving the job unnamed', async () => {
    const her = await customerWho('sms');
    // Ten words, so still named on WhatsApp, and longer than 120 characters.
    const title =
      'Redecorate, replaster throughout downstairs-hallway, kitchen-diner/utility-room, cloakroom/shower-room and understairs-storage-cupboard including skirtings';
    const quote = await approvedFor(her.partyId, { title, instant: true });
    expect(await quote.deliver()).toMatchObject({ outcome: 'sent' });
    expect(quote.wires()).toEqual([
      [
        'sms',
        `Hi there, your quote for your job is ready. Everything is on the link, the itemised price and the booking. Any questions, just reply here. See your quote: ${await quote.link()}`,
      ],
    ]);
  });

  /** Intent: a customer with only an email gets the plain email copy first time. */
  it('emails a customer with only an email the plain copy on the first try', async () => {
    const her = await customerWho(null);
    const quote = await approvedFor(her.partyId);
    expect(await quote.deliver()).toMatchObject({ outcome: 'sent' });
    expect(quote.providers.email.sent).toHaveLength(1);
    const [letter] = quote.providers.email.sent;
    expect(letter).toMatchObject({ to: her.email, subject: 'Your quote' });
    expect(letter!.text).toContain(`See your quote: ${await quote.link()}`);
    expect(letter!.text).not.toMatch(/\*|Composed/);
    expect(quote.wires()).toEqual([]);
    expect(quote.composed).toEqual([]);
  });

  /**
   * Intent: once WhatsApp refuses her number the link goes by SMS as approved copy, or by email where
   * there is no usable mobile, in the same try, and nothing is left unsent for Ben.
   */
  it.each(['mobile', 'landline'] as const)(
    'sends the link another way when WhatsApp refuses her number at once (%s)',
    async (line) => {
      const her = await customerWho('whatsapp');
      const quote = await approvedFor(her.partyId);
      quote.providers.messaging.failNext('whatsapp', her.phone, 63003);
      quote.providers.messaging.lineTypes.set(her.phone, line);
      expect(await quote.deliver()).toMatchObject({ outcome: 'sent' });
      const link = await quote.link();
      expect(quote.wires()).toEqual(line === 'mobile' ? [['sms', quoteText(link)]] : []);
      expect(quote.providers.email.sent.map((m) => [m.to, m.text.includes(link)])).toEqual(
        line === 'mobile' ? [] : [[her.email, true]],
      );
      expect(await quote.unsent()).toEqual([]);
      expect(await quote.retry()).toBe('sent');
      expect(quote.wires().length + quote.providers.email.sent.length).toBe(1);
    },
  );

  /** Intent: a refusal that arrives after WhatsApp accepted the message still gets her the link, once. */
  it('queues the link again when a delivery report refuses it later, and sends it by text once', async () => {
    const her = await customerWho('whatsapp');
    const quote = await approvedFor(her.partyId);
    expect(await quote.deliver()).toMatchObject({ outcome: 'sent' });
    const [accepted] = quote.providers.messaging.sent;
    const report = await deliveryReported(
      t.db,
      business(),
      { deliveryId: accepted!.id, status: 'failed', code: 63003 },
      { providers: quote.providers },
    );
    if (report.outcome !== 'failed') throw new Error(report.outcome);
    const requeue = () =>
      withBusiness(t.db, business(), (scope) =>
        requeueRefusedQuoteLink(scope, {
          turnId: report.turnId,
          idempotencyKey: report.idempotencyKey,
          at: new Date(),
        }),
      );
    const queued = () =>
      t.admin<{ payload: { versionId: string } }>(
        `select payload from queue.jobs where type = 'quote.send_link' and dedupe_key = $1`,
        [`quote.send_link:${quote.versionId}:refused:${report.turnId}`],
      );
    // The provider repeats its report: one piece of work.
    expect(await requeue()).toBe(true);
    await requeue();
    expect((await queued()).map((row) => row.payload.versionId)).toEqual([quote.versionId]);
    expect(await quote.retry()).toBe('sent');
    expect(quote.wires()).toEqual([
      ['whatsapp', `Composed for WhatsApp: *${await quote.link()}*`],
      ['sms', quoteText(await quote.link())],
    ]);
    expect(await quote.unsent()).toEqual([]);
    expect(await requeue()).toBe(false);
  });

  /** Intent: only a WhatsApp refusal of her number sends the link another way (ruling 250: WhatsApp, else SMS). */
  it('leaves a failure that is no refusal of her number to Ben’s card', async () => {
    const her = await customerWho('whatsapp');
    const quote = await approvedFor(her.partyId);
    await quote.deliver();
    const report = await deliveryReported(
      t.db,
      business(),
      { deliveryId: quote.providers.messaging.sent[0]!.id, status: 'failed', code: 63016 },
      { providers: quote.providers },
    );
    if (report.outcome !== 'failed') throw new Error(report.outcome);
    expect(
      await withBusiness(t.db, business(), (scope) =>
        requeueRefusedQuoteLink(scope, {
          turnId: report.turnId,
          idempotencyKey: report.idempotencyKey,
          at: new Date(),
        }),
      ),
    ).toBe(false);
    expect(await quote.unsent()).toHaveLength(1);
  });

  /**
   * Intent: she gets the link once; a try whose outcome nobody knows is never repeated another way.
   * Once a later version replaces it, its queued retry finishes instead of running out its attempts.
   */
  it('does not text the link while an earlier try may still reach her', async () => {
    const her = await customerWho('whatsapp');
    const quote = await approvedFor(her.partyId);
    const whatsapp = quote.providers.messaging.sendWhatsApp;
    quote.providers.messaging.sendWhatsApp = () => Promise.reject(new Error('socket hang up'));
    expect(await quote.deliver()).toMatchObject({ outcome: 'retry' });
    quote.providers.messaging.sendWhatsApp = whatsapp;
    // Another message to her number is then refused.
    quote.providers.messaging.failNext('whatsapp', her.phone, 63003);
    await sendMessage(
      t.db,
      business(),
      {
        sender: 'desk.human_reply',
        approver: partyActor(business().parties.operator),
        toPartyId: her.partyId,
        body: 'Did that come through?',
        preparedThrough: await withBusiness(t.db, business(), (scope) =>
          customerInputSequence(scope, her.partyId),
        ),
        idempotencyKey: randomUUID(),
      },
      { providers: quote.providers },
    );
    expect(await quote.retry()).toBe('retry');
    await approveOrEditQuote(t.db, business(), {
      versionId: quote.versionId,
      byPartyId: business().parties.operator,
      edit: { lines: [{ lineKey: 'line_1', minutes: 90 }] },
    });
    expect(await quote.retry()).toBe('not_sendable');
    expect(quote.wires()).toEqual([]);
    expect(quote.providers.email.sent).toEqual([]);
  });
});

it("records an imported quote at the business's own standard VAT rate, not a figure of its own", async () => {
  const business = seeded.first;
  const initial = (await withBusiness(t.db, business, loadPricingSettings)).settings;
  try {
    await setPricingSetting(business, 'vatStandardRateBps', 1750);
    const jobId = await newJob(business);
    const imported = await withBusiness(t.db, business, (scope) =>
      recordImportedQuote(scope, {
        jobId,
        sourceKey: `test:vat:${jobId}`,
        standing: 'approved',
        approvedByPartyId: business.parties.contractor,
        agreedLabourSharePercent: 60,
        lines: [
          {
            description: 'Imported work',
            category: 'other',
            minutes: 60,
            labourPence: 6000,
            materialsPence: 0,
          },
        ],
        depositPence: 0,
        by: TEST,
      }),
    );
    const lines = (await version(business, imported.versionId)).lines;
    // The first business is registered for VAT.
    expect(lines.map((line) => line.vatRateBps)).toEqual([1750]);
  } finally {
    await setPricingSetting(business, 'vatStandardRateBps', initial.vatStandardRateBps);
  }
});

// The moved-over lines are filed Other; re-filing them by their words moves no pound.
it('re-files a moved-over line to a category and sub-categories without touching its price, once', async () => {
  const business = seeded.first;
  const jobId = await newJob(business);
  const imported = await withBusiness(t.db, business, (scope) =>
    recordImportedQuote(scope, {
      jobId,
      sourceKey: `test:refile:${jobId}`,
      standing: 'approved',
      approvedByPartyId: business.parties.contractor,
      agreedLabourSharePercent: 60,
      lines: [
        {
          description: 'Fit electric shower and replace the bath tap',
          category: 'other',
          minutes: 90,
          labourPence: 12000,
          materialsPence: 3500,
        },
      ],
      depositPence: 0,
      by: TEST,
    }),
  );
  const [before] = (await version(business, imported.versionId)).lines;
  const [line] = (await withBusiness(t.db, business, importedLinesToRefile)).filter(
    (candidate) => candidate.lineKey === before!.lineKey && candidate.description === before!.description,
  );
  expect(line).toMatchObject({ category: 'other', subcategories: [] });
  const refile = (subcategories: string[]) =>
    withBusiness(t.db, business, (scope) =>
      refileImportedLine(scope, {
        lineId: line!.lineId,
        category: 'plumbing_minor',
        subcategories,
        by: TEST,
      }),
    );
  // An old line naming two trades keeps one category and the skills of both, once each.
  expect(await refile(['taps', 'light_fittings', 'taps', 'not_a_skill'])).toBe('refiled');
  const [after] = (await version(business, imported.versionId)).lines;
  expect(after).toMatchObject({ category: 'plumbing_minor', subcategories: ['taps', 'light_fittings'] });
  expect({ ...after, category: 'other', subcategories: [] }).toEqual(before);
  // Each line is processed once: its event is the record, whatever a repeat run would answer.
  expect(await refile(['radiators_valves'])).toBe('skipped');
  expect((await version(business, imported.versionId)).lines[0]).toEqual(after);
  const filed = await withBusiness(t.db, business, (scope) =>
    scope.tx
      .select({ payload: schema.events.payload })
      .from(schema.events)
      .where(
        and(
          eq(schema.events.businessId, scope.businessId),
          eq(schema.events.type, 'quote.line_refiled'),
          eq(schema.events.subjectId, line!.lineId),
        ),
      ),
  );
  expect(filed.map((event) => event.payload)).toEqual([
    {
      quoteVersionId: imported.versionId,
      lineKey: before!.lineKey,
      fromCategory: 'other',
      category: 'plumbing_minor',
      subcategories: ['taps', 'light_fittings'],
    },
  ]);
  expect(await withBusiness(t.db, business, importedLinesToRefile)).not.toContainEqual(
    expect.objectContaining({ lineId: line!.lineId }),
  );
});

it('records a moved-over line the model leaves as other, so a repeat run never reads it again', async () => {
  const business = seeded.first;
  const jobId = await newJob(business);
  const imported = await withBusiness(t.db, business, (scope) =>
    recordImportedQuote(scope, {
      jobId,
      sourceKey: `test:unplaced:${jobId}`,
      standing: 'approved',
      approvedByPartyId: business.parties.contractor,
      agreedLabourSharePercent: 60,
      lines: [
        {
          description: 'Sort out the thing',
          category: 'other',
          minutes: 30,
          labourPence: 3000,
          materialsPence: 0,
        },
      ],
      depositPence: 0,
      by: TEST,
    }),
  );
  const [stored] = (await version(business, imported.versionId)).lines;
  const find = () =>
    withBusiness(t.db, business, importedLinesToRefile).then((lines) =>
      lines.find(
        (candidate) =>
          candidate.description === 'Sort out the thing' && candidate.lineKey === stored!.lineKey,
      ),
    );
  const lineId = (await find())!.lineId;
  const refile = (category: 'other' | 'plumbing_minor', subcategories: string[]) =>
    withBusiness(t.db, business, (scope) =>
      refileImportedLine(scope, { lineId, category, subcategories, by: TEST }),
    );
  expect(await refile('other', [])).toBe('unchanged');
  expect(await find()).toBeUndefined();
  // A different answer later cannot move a line already placed.
  expect(await refile('plumbing_minor', ['taps'])).toBe('skipped');
  expect((await version(business, imported.versionId)).lines[0]).toMatchObject({
    category: 'other',
    subcategories: [],
  });
});

it('leaves an edited copy of a moved-over line alone: only the cutover version is re-filed', async () => {
  const business = seeded.first;
  const jobId = await newJob(business);
  const imported = await withBusiness(t.db, business, (scope) =>
    recordImportedQuote(scope, {
      jobId,
      sourceKey: `test:cutover-only:${jobId}`,
      standing: 'draft',
      agreedLabourSharePercent: 60,
      lines: [
        {
          description: 'Replace the hall light',
          category: 'other',
          minutes: 30,
          labourPence: 3000,
          materialsPence: 0,
        },
      ],
      depositPence: 0,
      by: TEST,
    }),
  );
  const [stored] = (await version(business, imported.versionId)).lines;
  const original = (await withBusiness(t.db, business, importedLinesToRefile)).find(
    (candidate) =>
      candidate.lineKey === stored!.lineKey && candidate.description === 'Replace the hall light',
  )!.lineId;
  // Ben edits it: the new version's line keeps the imported flag but is no longer the cutover's.
  const edited = await approveOrEditQuote(t.db, business, {
    versionId: imported.versionId,
    byPartyId: business.parties.operator,
    edit: { lines: [{ lineKey: stored!.lineKey, minutes: 45 }] },
  });
  const [copy] = (await version(business, edited.versionId)).lines;
  expect(copy).toMatchObject({ category: 'other', flags: ['imported'] });
  const unprocessed = await withBusiness(t.db, business, importedLinesToRefile);
  expect(unprocessed.map((line) => line.lineId)).toContain(original);
  expect(unprocessed.map((line) => line.lineId)).not.toContain(copy!.id);
  expect(
    await withBusiness(t.db, business, (scope) =>
      refileImportedLine(scope, {
        lineId: copy!.id,
        category: 'plumbing_minor',
        subcategories: ['taps'],
        by: TEST,
      }),
    ),
  ).toBe('skipped');
});

describe('answered pay snapshots', () => {
  it('preserves share and VAT through held extra work approval', async () => {
    const kind = 'extra_work' as const;
    const business = seeded.first;
    const initial = (await withBusiness(t.db, business, loadPricingSettings)).settings;
    try {
      await setPricingSetting(business, 'handymanLabourSharePercent', 70);
      await setPricingSetting(business, 'vatStandardRateBps', 2000);
      const drafted = await draftedJob();
      const approved = await approveOrEditQuote(t.db, business, {
        versionId: drafted.versionId,
        byPartyId: business.parties.operator,
      });
      await withBusiness(t.db, business, (scope) =>
        decideQuoteLines(scope, {
          versionId: approved.versionId,
          declined: ['line_2'],
          by: partyActor(business.parties.customer),
        }),
      );
      await setPricingSetting(business, 'handymanLabourSharePercent', 60);
      await setPricingSetting(business, 'vatStandardRateBps', 0);
      const input = {
        versionId: approved.versionId,
        byPartyId: business.parties.contractor,
        kind,
        // The time on extra work is his; sending the line to Ben is what holds it.
        edit: {
          lines: [
            { lineKey: 'line_1', minutes: 90 },
            { lineKey: 'patch', add: { title: 'Paint a patch', category: 'painting' as const, minutes: 20 } },
          ],
        },
        sentToOperator: ['line_1'],
      };
      const held = await approveOrEditQuote(t.db, business, input);
      expect(held.status).toBe('held');
      const before = await version(business, held.versionId);
      expect(before.pricing).toMatchObject({ handymanLabourSharePercent: 70 });
      expect(before.lines.find((line) => line.lineKey === 'line_1')!.vatRateBps).toBe(2000);
      expect(before.lines.find((line) => line.lineKey === 'patch')!.vatRateBps).toBe(0);
      const pay = handymanPayOf(
        before.lines.filter((line) => line.status !== 'declined'),
        70,
      );
      const decided = await decideHeldQuote(t.db, business, {
        versionId: held.versionId,
        byPartyId: business.parties.operator,
        decision: 'approve',
      });
      expect(decided.status).toBe('offered');
      const after = await version(business, decided.versionId);
      expect(after.pricing).toMatchObject({ handymanLabourSharePercent: 70 });
      expect(payOf(after, 60)).toBe(pay);
      {
        await acceptOfferedQuote(t.db, business, {
          versionId: after.id,
          byPartyId: business.parties.customer,
        });
        expect(payOf(await version(business, after.id), 60)).toBe(pay);
      }
    } finally {
      await setPricingSetting(business, 'handymanLabourSharePercent', initial.handymanLabourSharePercent);
      await setPricingSetting(business, 'vatStandardRateBps', initial.vatStandardRateBps);
    }
  });
});

it('preserves an approved price after scope withdrawal, bars new delivery, and returns an earlier send receipt truthfully', async () => {
  const first = await draftedJob();
  await approveOrEditQuote(t.db, seeded.first, {
    versionId: first.versionId,
    byPartyId: seeded.first.parties.operator,
  });
  const historical = await version(seeded.first, first.versionId);
  const providers = createFakeProviders('scope-receipt-');
  const input = {
    providers,
    jobId: first.jobId,
    quoteId: first.quoteId,
    versionId: first.versionId,
    publicSiteOrigin: 'https://quotes.example.invalid',
    now: new Date(),
  };
  expect(await deliverApprovedQuote(t.db, seeded.first, input)).toBe(true);
  const sent = providers.messaging.sent.map((send) => send.body);
  await withBusiness(t.db, seeded.first, (scope) =>
    reviewQuoteScope(scope, { jobId: first.jobId, turnId: randomUUID(), by: TEST }),
  );
  expect(await version(seeded.first, first.versionId)).toEqual(historical);
  expect((await jobQuote(seeded.first, first.jobId))?.current).toBeNull();
  expect(await deliverApprovedQuote(t.db, seeded.first, input)).toBe(true);
  expect(providers.messaging.sent.map((send) => send.body)).toEqual(sent);
  await expect(
    approveOrEditQuote(t.db, seeded.first, {
      versionId: first.versionId,
      byPartyId: seeded.first.parties.operator,
    }),
  ).rejects.toThrow(/current scope/);

  const unsent = await draftedJob();
  await approveOrEditQuote(t.db, seeded.first, {
    versionId: unsent.versionId,
    byPartyId: seeded.first.parties.operator,
  });
  await withBusiness(t.db, seeded.first, (scope) =>
    reviewQuoteScope(scope, { jobId: unsent.jobId, turnId: randomUUID(), by: TEST }),
  );
  expect(
    await deliverApprovedQuote(t.db, seeded.first, {
      ...input,
      jobId: unsent.jobId,
      quoteId: unsent.quoteId,
      versionId: unsent.versionId,
    }),
  ).toBe(false);
  expect(providers.messaging.sent.map((send) => send.body)).toEqual(sent);
});

it('returns scope review references on replay and preserves approved scope for pending review', async () => {
  const quoted = await draftedJob();
  await approveOrEditQuote(t.db, seeded.first, {
    versionId: quoted.versionId,
    byPartyId: seeded.first.parties.operator,
  });
  const historical = await version(seeded.first, quoted.versionId);
  const input = { jobId: quoted.jobId, turnId: randomUUID(), by: TEST };
  const review = (pendingOnly: boolean) =>
    withBusiness(t.db, seeded.first, (scope) => reviewQuoteScope(scope, { ...input, pendingOnly }));
  const pending = await review(true);
  expect(pending).toEqual([expect.objectContaining({ id: quoted.versionId, quoteId: quoted.quoteId })]);
  expect(await review(true)).toEqual(pending);
  expect((await jobQuote(seeded.first, quoted.jobId))?.current).toEqual(historical);
  const changed = await review(false);
  expect(changed).toEqual(pending);
  expect(await review(false)).toEqual(changed);
  expect((await jobQuote(seeded.first, quoted.jobId))?.current).toBeNull();
  expect(await version(seeded.first, quoted.versionId)).toEqual(historical);
});

describe('quoteReadyWords', () => {
  const link = 'https://quotes.example.invalid/q/abc';
  const tomorrow = { day: '2026-10-08' };
  it("is the founder's quote-ready message with an instant price", () => {
    expect(
      quoteReadyWords({
        firstName: 'Priya',
        job: 'kitchen tap',
        instant: true,
        start: tomorrow,
        link,
        callLine: null,
      }),
    ).toBe(
      [
        'Hi Priya 👋',
        'Your quote for the *kitchen tap* is ready.',
        "It's a *fixed price* you can book now, earliest start Thu 8 Oct. No visit needed.",
        `👉 See your quote: ${link}`,
        'Handy Services',
      ].join('\n\n'),
    );
  });

  // The words say what the quote page does (30 Nov 2026): its first day, as the page writes it, or no
  // dates online. No quote-ready message says the job is done within 7 days.
  it('names the earliest start past a week, and no dates where the page has none', () => {
    const words = (start: { day: string } | null) =>
      quoteReadyWords({ firstName: 'Priya', job: null, instant: true, start, link, callLine: null });
    expect(words({ day: '2026-10-19' })).toContain(
      "It's a *fixed price* you can book now, earliest start Mon 19 Oct. No visit needed.",
    );
    expect(words(null)).toContain(
      "It's a *fixed price*, no visit needed. We have no dates to show online just now: message us and we will find you one.",
    );
    expect(`${words({ day: '2026-10-19' })} ${words(null)}`).not.toMatch(/7 days/);
  });

  // Exception 12e9e3d0, 9 Dec 2026: a page whose only days were Priority's was sent "no dates online".
  it('says a page with no day to pick but Priority, or today, books that at the Priority price', () => {
    const words = (sooner: 'priority' | 'today') =>
      quoteReadyWords({
        firstName: 'Priya',
        job: null,
        instant: true,
        start: { day: null, sooner },
        link,
        callLine: null,
      });
    expect(words('priority')).toContain(
      "It's a *fixed price*, no visit needed. There's no day to pick just now, but you can book it now with *Priority*, at the Priority price shown on your quote.",
    );
    expect(words('today')).toContain(
      "It's a *fixed price*, no visit needed. There's no other day to pick just now, but you can book it for today, at the Priority price shown on your quote, while that time is free.",
    );
    expect(`${words('priority')} ${words('today')}`).not.toMatch(/no dates|message us/);
  });

  it('claims no instant price for a quote without one, and reads without a name or a job', () => {
    expect(quoteReadyWords({ firstName: null, job: null, instant: false, link, callLine: null })).toBe(
      ['Hi there 👋', 'Your quote is ready.', `👉 See your quote: ${link}`, 'Handy Services'].join('\n\n'),
    );
  });

  it('carries the call offer before the sign-off where the house rules say so', () => {
    expect(
      quoteReadyWords({ firstName: 'Priya', job: null, instant: true, link, callLine: QUOTE_CALL_LINE }),
    ).toMatch(new RegExp(`\n\n${QUOTE_CALL_LINE.replace(/\./g, '\\.')}\n\nHandy Services$`));
  });
});
