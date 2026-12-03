/**
 * The one price writer, over two seeded businesses: the engine's draft, the handyman's approve or
 * edit inside and outside the envelope, the operator's decision, and what is refused. A fake model
 * and a scripted estimator; an embedded Postgres.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { customerInputSequence, deliveryReported, receiveMessage, sendMessage } from '@handy-os/comms';
import { createFakeProviders } from '@handy-os/comms/testing';
import {
  APPROVED_TEMPLATES,
  APPROVED_TEMPLATE_SETTING,
  exceptionKey,
  partyActor,
  QUOTE_CALL_LINE,
  QUOTE_READY_TEMPLATE,
  systemActor,
} from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, writeSetting } from '@handy-os/db';
import { openException } from '@handy-os/desk';
import {
  createTestDatabase,
  failure,
  seedTestBusinesses,
  type SeededBusiness,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { addIdentifier, assignRole, createParty, PermissionDeniedError } from '@handy-os/identity';
import { and, eq, sql } from 'drizzle-orm';
import type { IntakeLine } from './estimator';
import {
  deliverApprovedQuote,
  deliverQuoteNow,
  type QuoteMessageFacts,
  quoteLink,
  lastSentQuote,
  quoteReadyWords,
  requeueRefusedQuoteLink,
  retryApprovedQuoteLink,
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
  previewQuoteEdit,
  QuoteEditRejectedError,
  QuoteVersionNotFoundError,
  recordImportedQuote,
  StaleQuoteVersionError,
} from './price-writer';
import { QuoteEconomicsError, raiseQuoteEconomics } from './economics';
import { handymanPayOf, payOf } from './pay';
import { listHeldQuoteVersions, loadQuoteForJob, loadQuoteVersion } from './quotes';
import { draftQuoteFromIntake } from './route';
import { loadPricingSettings, pricingSettingKey, type PricingSettings } from './settings';
import { createFakeModel, createFakeRunner, type FakeModel } from './testing';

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
) {
  const jobId = await newJob(business, job);
  const drafted = await draftQuoteFromIntake(
    t.db,
    business,
    { jobId, intakeLines: intake },
    { llm, runner: goodRunner(), retryDelayMs: 0 },
  );
  return { jobId, ...drafted, llm };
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

  it('still drafts when the estimator fails: reference-rate prices, every line flagged, nothing the handyman can approve himself', async () => {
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

    // No line has an AI estimate, so approving it is beyond the handyman: it is held for the operator.
    const decision = await approveOrEditQuote(t.db, seeded.first, {
      versionId: drafted.versionId,
      byPartyId: seeded.first.parties.contractor,
    });
    expect(decision.status).toBe('held');
    expect(decision.envelope.breaches.map((b) => b.kind)).toEqual(['no_ai_estimate', 'no_ai_estimate']);
    expect(decision.totalPence).toBe(draft.totalPence);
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

describe('the handyman approves or edits', () => {
  const handyman = () => seeded.first.parties.contractor;
  const operator = () => seeded.first.parties.operator;

  it('approves the draft as it stands, in his own name, without a new version', async () => {
    const { versionId, quoteId } = await draftedJob();
    const decision = await approveOrEditQuote(t.db, seeded.first, { versionId, byPartyId: handyman() });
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
      approvedBy: partyActor(handyman()),
      envelopeCheck: 'inside',
    });
    expect((await eventsAbout(versionId)).map((e) => e.type)).toEqual([
      'quote.version_drafted',
      'quote.version_approved',
    ]);
    // There is nothing left to approve.
    await expect(
      approveOrEditQuote(t.db, seeded.first, { versionId, byPartyId: handyman() }),
    ).rejects.toThrow(/already approved/);
  });

  it('changes a time by one step and the materials: the engine recalculates, and the result is his to approve', async () => {
    const { jobId, versionId, llm } = await draftedJob();
    const asked = llm.calls.length;
    const decision = await approveOrEditQuote(t.db, seeded.first, {
      versionId,
      byPartyId: handyman(),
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
      timeSource: 'handyman',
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
    // The line he did not touch is exactly what it was.
    expect(shelves).toMatchObject({
      minutes: 90,
      timeSource: 'model',
      priceBasis: 'model',
      labourPence: 12_000,
    });
    expect(edited).toMatchObject({
      status: 'approved',
      createdBy: partyActor(handyman()),
      approvedBy: partyActor(handyman()),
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
      'quote.version_superseded',
    ]);
    expect(await eventsAbout(decision.versionId)).toEqual([
      { type: 'quote.version_approved', actor: partyActor(handyman()) },
    ]);
  });

  it('holds a quote for the operator when the handyman sends a line over, and the card names the line', async () => {
    const { jobId, versionId } = await draftedJob();
    const draft = await version(seeded.first, versionId);
    // A line that is not on the quote cannot be sent over: nothing is written.
    await expect(
      approveOrEditQuote(t.db, seeded.first, {
        versionId,
        byPartyId: handyman(),
        sentToOperator: ['line_9'],
      }),
    ).rejects.toThrow(QuoteEditRejectedError);
    expect((await jobQuote(seeded.first, jobId))?.held).toBeNull();

    // He changes nothing and sends one line to Ben: the whole quote waits, unsent.
    const decision = await approveOrEditQuote(t.db, seeded.first, {
      versionId,
      byPartyId: handyman(),
      sentToOperator: ['line_2'],
    });
    expect(decision.status).toBe('held');
    expect(decision.envelope).toEqual({
      check: 'outside',
      breaches: [{ kind: 'sent_to_operator', lineKey: 'line_2' }],
    });
    const held = await version(seeded.first, decision.versionId);
    expect(held).toMatchObject({
      status: 'held',
      approvedBy: null,
      envelopeCheck: 'outside',
      createdBy: partyActor(handyman()),
    });
    expect(held.breaches).toEqual(decision.envelope.breaches);
    expect(held.lines.map((line) => [line.lineKey, line.minutes])).toEqual(
      draft.lines.map((line) => [line.lineKey, line.minutes]),
    );
    expect(await eventsAbout(decision.versionId)).toEqual([
      { type: 'quote.version_held', actor: partyActor(handyman()) },
    ]);
    const quote = await jobQuote(seeded.first, jobId);
    expect(quote?.current).toMatchObject({ id: versionId, status: 'draft' });
    expect(quote?.held?.id).toBe(decision.versionId);
    const exceptions = await withBusiness(t.db, seeded.first, listHeldQuoteVersions);
    expect(exceptions.map((v) => v.id)).toContain(decision.versionId);
    expect(await withBusiness(t.db, seeded.second, listHeldQuoteVersions)).toEqual([]);
    const other = draft.lines.find((line) => line.lineKey === 'line_2')!;
    const raised = await withBusiness(t.db, seeded.first, (scope) =>
      openException(scope, exceptionKey.outsideGuardrails(decision.versionId)),
    );
    expect(raised).toMatchObject({
      kind: 'outside_guardrails',
      reason: 'sent_to_operator',
      jobId,
      assignee: 'desk',
      context: {
        estimatedMinutes: other.aiMinutes,
        proposedMinutes: other.minutes,
        maxSteps: 1,
        lineKeys: ['line_2'],
      },
    });

    // He thinks again and stands behind every line: the held version is withdrawn, the new one approved.
    const second = await approveOrEditQuote(t.db, seeded.first, {
      versionId,
      byPartyId: handyman(),
      edit: { lines: [{ lineKey: 'line_1', minutes: 75 }] },
    });
    expect(second).toMatchObject({ status: 'approved', versionNo: 3 });
    expect((await version(seeded.first, decision.versionId)).status).toBe('superseded');
    expect(
      await withBusiness(t.db, seeded.first, (scope) =>
        openException(scope, exceptionKey.outsideGuardrails(decision.versionId)),
      ),
    ).toBeNull();
  });

  it('names on the card only the line he sent over, not a line whose time he moved a long way', async () => {
    const { versionId } = await draftedJob();
    const draft = await version(seeded.first, versionId);
    const other = draft.lines.find((line) => line.lineKey === 'line_2')!;
    const decision = await approveOrEditQuote(t.db, seeded.first, {
      versionId,
      byPartyId: handyman(),
      edit: { lines: [{ lineKey: 'line_1', minutes: 90 }] },
      sentToOperator: ['line_2'],
    });
    expect(decision.status).toBe('held');
    expect(decision.envelope.breaches).toEqual([{ kind: 'sent_to_operator', lineKey: 'line_2' }]);
    const raised = await withBusiness(t.db, seeded.first, (scope) =>
      openException(scope, exceptionKey.outsideGuardrails(decision.versionId)),
    );
    // The time he moved is his own; the card is about the line he would not stand behind.
    expect(raised).toMatchObject({
      reason: 'sent_to_operator',
      context: { estimatedMinutes: other.aiMinutes, proposedMinutes: other.minutes, lineKeys: ['line_2'] },
    });
    expect((await version(seeded.first, decision.versionId)).lines[0]).toMatchObject({
      minutes: 90,
      timeSource: 'handyman',
    });
  });

  it('one step either way is his: the edit is approved in his name and nothing is raised', async () => {
    for (const minutes of [45, 75]) {
      const { versionId } = await draftedJob();
      const decision = await approveOrEditQuote(t.db, seeded.first, {
        versionId,
        byPartyId: handyman(),
        edit: { lines: [{ lineKey: 'line_1', minutes }] },
      });
      expect(decision).toMatchObject({ status: 'approved', envelope: { check: 'inside', breaches: [] } });
      expect(
        await withBusiness(t.db, seeded.first, (scope) =>
          openException(scope, exceptionKey.outsideGuardrails(decision.versionId)),
        ),
      ).toBeNull();
    }
  });

  it('a time any distance from the estimate is still his: approved in his name, nothing held, nothing raised', async () => {
    // Two steps up, four steps up, three steps down: none of them is the operator's any more.
    for (const minutes of [90, 120, 15]) {
      const { jobId, versionId } = await draftedJob();
      const decision = await approveOrEditQuote(t.db, seeded.first, {
        versionId,
        byPartyId: handyman(),
        edit: { lines: [{ lineKey: 'line_1', minutes }] },
      });
      expect(decision).toMatchObject({
        versionNo: 2,
        status: 'approved',
        envelope: { check: 'inside', breaches: [] },
      });
      const approved = await version(seeded.first, decision.versionId);
      expect(approved).toMatchObject({
        status: 'approved',
        approvedBy: partyActor(handyman()),
        createdBy: partyActor(handyman()),
        envelopeCheck: 'inside',
        supersedesVersionId: versionId,
      });
      expect(approved.breaches).toEqual([]);
      expect(approved.lines[0]).toMatchObject({ minutes, aiMinutes: 60, timeSource: 'handyman' });
      expect(await eventsAbout(decision.versionId)).toEqual([
        { type: 'quote.version_approved', actor: partyActor(handyman()) },
      ]);

      // It replaces the draft; nothing waits for Ben.
      expect((await version(seeded.first, versionId)).status).toBe('superseded');
      expect(await jobQuote(seeded.first, jobId)).toMatchObject({
        current: { id: decision.versionId, status: 'approved' },
        held: null,
      });
      const exceptions = await withBusiness(t.db, seeded.first, listHeldQuoteVersions);
      expect(exceptions.map((v) => v.id)).not.toContain(decision.versionId);
      expect(
        await withBusiness(t.db, seeded.first, (scope) =>
          openException(scope, exceptionKey.outsideGuardrails(decision.versionId)),
        ),
      ).toBeNull();
    }
  });

  it('a change of price-list materials stays inside when the times stay on their steps', async () => {
    const { versionId } = await draftedJob();
    const decision = await approveOrEditQuote(t.db, seeded.first, {
      versionId,
      byPartyId: handyman(),
      edit: { lines: [{ lineKey: 'line_2', materials: [{ skuCode: 'MAT-TV-BRACKET-55', quantity: 4 }] }] },
    });
    expect(decision).toMatchObject({ status: 'approved', envelope: { check: 'inside', breaches: [] } });
  });

  it('the handyman changes times and materials only: adding, removing or rewording a line is refused with the reason (PRD 17)', async () => {
    const { versionId, jobId } = await draftedJob();
    const attempt = (edit: unknown) =>
      approveOrEditQuote(t.db, seeded.first, { versionId, byPartyId: handyman(), edit });
    for (const [edit, reason] of [
      [{ lines: [{ lineKey: 'line_2', remove: true }] }, /to take a line off, ask Ben/],
      [
        {
          lines: [
            {
              lineKey: 'extra_1',
              add: { title: 'Ease the back door', category: 'door_fitting', minutes: 60 },
            },
          ],
        },
        /to add work, ask Ben/,
      ],
      [
        { lines: [{ lineKey: 'extra_1', add: { skuCode: 'SHELF-FIT-01', unitCount: 3 } }] },
        /to add work, ask Ben/,
      ],
      [
        { lines: [{ lineKey: 'line_1', assumptions: ['Isolation valve works'] }] },
        /the wording is the quote’s/,
      ],
      [{ lines: [{ lineKey: 'line_1', notIncluded: ['Anything else'] }] }, /the wording is the quote’s/],
      [
        { lines: [{ lineKey: 'line_1', steps: ['Fit valve: add an isolation valve first'] }] },
        /the wording is the quote’s/,
      ],
    ] as const) {
      const refused = attempt(edit);
      await expect(refused).rejects.toBeInstanceOf(QuoteEditRejectedError);
      await expect(refused).rejects.toThrow(reason);
      await expect(
        previewQuoteEdit(t.db, seeded.first, { versionId, byPartyId: handyman(), edit }),
      ).rejects.toThrow(reason);
    }
    expect(
      (
        await t.admin(
          `select 1 from quote_versions v join quotes q on q.id = v.quote_id where q.job_id = $1`,
          [jobId],
        )
      ).length,
    ).toBe(1);
    // A time and the materials in one edit, with the wording sent back unchanged, is his to approve.
    const base = await version(seeded.first, versionId);
    const decision = await attempt({
      lines: [
        { lineKey: 'line_1', minutes: 75, assumptions: base.lines[0]!.assumptions },
        { lineKey: 'line_2', materials: [{ skuCode: 'MAT-TV-BRACKET-55', quantity: 2 }] },
      ],
    });
    expect(decision).toMatchObject({ status: 'approved' });
    expect((await version(seeded.first, decision.versionId)).approvedBy).toBe(`party:${handyman()}`);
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
      approveOrEditQuote(t.db, seeded.first, { versionId, byPartyId: handyman(), edit });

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
      byPartyId: handyman(),
      edit: { lines: [{ lineKey: 'line_1', minutes: 75 }] },
    });
    const stale = approveOrEditQuote(t.db, seeded.first, {
      versionId,
      byPartyId: handyman(),
      edit: { lines: [{ lineKey: 'line_1', minutes: 90 }] },
    });
    await expect(stale).rejects.toBeInstanceOf(StaleQuoteVersionError);
    await expect(stale).rejects.toThrow(/is superseded, not the version that stands: reload/);
  });

  it('is his job’s handyman or the operator: nobody else approves, and never across businesses', async () => {
    const { versionId } = await draftedJob();
    const other = await anotherHandyman(seeded.first);
    for (const partyId of [
      other,
      seeded.first.parties.customer,
      seeded.first.parties.tenant,
      randomUUID(),
      'not-a-uuid',
    ]) {
      await expect(
        approveOrEditQuote(t.db, seeded.first, { versionId, byPartyId: partyId }),
      ).rejects.toBeInstanceOf(PermissionDeniedError);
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

    // A job with nobody assigned: the handyman holds the role, but it is not his job.
    const unassigned = await newJob(seeded.first, { assigned: false });
    const drafted = await draftQuoteFromIntake(
      t.db,
      seeded.first,
      { jobId: unassigned, intakeLines: intake },
      { llm: goodModel(), runner: goodRunner(), retryDelayMs: 0 },
    );
    await expect(
      approveOrEditQuote(t.db, seeded.first, { versionId: drafted.versionId, byPartyId: handyman() }),
    ).rejects.toBeInstanceOf(PermissionDeniedError);
  });

  it('the step table is the business’s setting: it sizes what is recorded, and no longer limits his time', async () => {
    const { versionId, jobId } = await draftedJob(seeded.second);
    await setPricingSetting(seeded.second, 'timeSteps', [{ belowMinutes: null, stepMinutes: 5 }]);
    await setPricingSetting(seeded.second, 'depositPercent', 'a third');
    const read = await withBusiness(t.db, seeded.second, loadPricingSettings);
    expect(read.settings).toMatchObject({
      timeSteps: [{ belowMinutes: null, stepMinutes: 5 }],
      depositPercent: 30,
    });
    expect(read.ignored).toEqual(['pricing.deposit_percent']);
    // The first business's steps are its own.
    expect((await withBusiness(t.db, seeded.first, loadPricingSettings)).settings.timeSteps).toEqual([
      { belowMinutes: 120, stepMinutes: 15 },
      { belowMinutes: 361, stepMinutes: 30 },
      { belowMinutes: null, stepMinutes: 60 },
    ]);

    // One step of 5 minutes from 60 is 55 or 65. 70 is two steps, and it is still his.
    const decision = await approveOrEditQuote(t.db, seeded.second, {
      versionId,
      byPartyId: seeded.second.parties.contractor,
      edit: { lines: [{ lineKey: 'line_1', minutes: 70 }] },
    });
    expect(decision).toMatchObject({ status: 'approved', envelope: { check: 'inside', breaches: [] } });
    // The move is recorded against this business's step, not the default 15 minutes.
    expect(await adjustmentsFor(seeded.second, jobId)).toMatchObject([
      { lineKey: 'line_1', aiMinutes: 60, minutes: 70, stepMinutes: 5, quoteVersionId: decision.versionId },
    ]);
  });
});

// Intent (ruled 3 Dec 2026): the materials trip comes at the same price. The mark is the diary's alone. The engine's collection fee, which reads a
// field of the same name, is never fed it, so a marked line costs what it did.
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
        byPartyId: seeded.first.parties.contractor,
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

describe('a preview of his edit', () => {
  const handyman = () => seeded.first.parties.contractor;
  const written = async () =>
    Promise.all([
      t.admin<{ n: string }>('select count(*) as n from events'),
      t.admin<{ n: string }>('select count(*) as n from quote_versions'),
    ]).then((counts) => counts.map((rows) => rows[0]?.n));
  const payOfVersion = (versionId: string) =>
    withBusiness(t.db, seeded.first, async (scope) => {
      const stored = await loadQuoteVersion(scope, versionId);
      const { settings } = await loadPricingSettings(scope);
      return handymanPayOf(stored!.lines, settings.handymanLabourSharePercent);
    });

  it('prices one step and two as his own, a line sent over as held, as the decision then does, and writes nothing', async () => {
    const { versionId } = await draftedJob();
    const before = await written();
    const asIs = await previewQuoteEdit(t.db, seeded.first, { versionId, byPartyId: handyman() });
    const edit = { lines: [{ lineKey: 'line_1', minutes: 75 }] };
    const oneStep = await previewQuoteEdit(t.db, seeded.first, { versionId, byPartyId: handyman(), edit });
    const twoSteps = await previewQuoteEdit(t.db, seeded.first, {
      versionId,
      byPartyId: handyman(),
      edit: { lines: [{ lineKey: 'line_1', minutes: 90 }] },
    });
    const sentOver = await previewQuoteEdit(t.db, seeded.first, {
      versionId,
      byPartyId: handyman(),
      edit,
      sentToOperator: ['line_1'],
    });
    expect(await written()).toEqual(before);
    expect(asIs).toEqual({ status: 'approved', payPence: await payOfVersion(versionId), welcomeGift: false });
    expect(oneStep.status).toBe('approved');
    expect(oneStep.payPence).toBeGreaterThan(asIs.payPence);
    expect(twoSteps.status).toBe('approved');
    expect(twoSteps.payPence).toBeGreaterThan(oneStep.payPence);
    expect(sentOver).toMatchObject({ status: 'held', payPence: oneStep.payPence });

    const decision = await approveOrEditQuote(t.db, seeded.first, { versionId, byPartyId: handyman(), edit });
    expect(decision.status).toBe(oneStep.status);
    expect(await payOfVersion(decision.versionId)).toBe(oneStep.payPence);
  });

  it('refuses what the decision refuses: a typed price, someone else, another business', async () => {
    const { versionId } = await draftedJob();
    await expect(
      previewQuoteEdit(t.db, seeded.first, {
        versionId,
        byPartyId: handyman(),
        edit: { lines: [{ lineKey: 'line_1', pricePence: 100 }] },
      }),
    ).rejects.toBeInstanceOf(QuoteEditRejectedError);
    await expect(
      previewQuoteEdit(t.db, seeded.first, { versionId, byPartyId: seeded.first.parties.customer }),
    ).rejects.toBeInstanceOf(PermissionDeniedError);
    await expect(
      previewQuoteEdit(t.db, seeded.second, { versionId, byPartyId: seeded.second.parties.operator }),
    ).rejects.toBeInstanceOf(QuoteVersionNotFoundError);
  });
});

describe('the operator decides', () => {
  const handyman = () => seeded.first.parties.contractor;
  const operator = () => seeded.first.parties.operator;
  const heldJob = async () => {
    const drafted = await draftedJob();
    const held = await approveOrEditQuote(t.db, seeded.first, {
      versionId: drafted.versionId,
      byPartyId: handyman(),
      edit: { lines: [{ lineKey: 'line_1', minutes: 120 }] },
      sentToOperator: ['line_1'],
    });
    expect(held.status).toBe('held');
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
      { type: 'quote.version_held', actor: partyActor(handyman()) },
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
            : approveOrEditQuote(t.db, seeded.first, { versionId, byPartyId: handyman() });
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
      const { versionId, jobId } = await draftedJob();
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
        if (!held)
          await raiseQuoteEconomics(
            scope,
            new QuoteEconomicsError(jobId, proposal.versionId, null, 'contribution_floor', true),
          );
        await raiseQuoteEconomics(
          scope,
          new QuoteEconomicsError(jobId, versionId, null, 'contribution_floor', true),
        );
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
      expect((await version(seeded.first, versionId)).status).toBe('draft');
      await withBusiness(t.db, seeded.first, async (scope) => {
        expect(await openException(scope, `quote_economics:${proposal.versionId}`)).toBeNull();
        expect(await openException(scope, `quote_economics:${versionId}`)).not.toBeNull();
        expect(await openException(scope, `quote_economics:${jobId}`)).not.toBeNull();
      });
    },
  );

  it('offers a new line inside his time steps and leaves the quote that stands', async () => {
    const { versionId, jobId } = await draftedJob();
    const decision = await approveOrEditQuote(t.db, seeded.first, {
      versionId,
      byPartyId: handyman(),
      kind: 'extra_work',
      edit: found('extra-long', 480),
    });
    expect(decision.status).toBe('offered');
    expect(decision.envelope.check).toBe('inside');
    expect(await jobQuote(seeded.first, jobId)).toMatchObject({
      current: { id: versionId, status: 'draft' },
      held: null,
    });
    expect(await version(seeded.first, decision.versionId)).toMatchObject({
      status: 'offered',
      approvedBy: partyActor(handyman()),
    });
    expect((await eventsAbout(decision.versionId)).map((event) => event.type)).toContain(
      'quote.version_offered',
    );
  });

  it('holds extra work when he sends a line to Ben, and does not replace the quote that stands', async () => {
    const { versionId, jobId } = await draftedJob();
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
      current: { id: versionId, status: 'draft' },
      held: { id: decision.versionId, status: 'held' },
    });
  });

  it('offers the operator’s extra work too: inside his steps it still waits for the customer', async () => {
    const { versionId, jobId } = await draftedJob();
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
    expect((await jobQuote(seeded.first, jobId))?.current).toMatchObject({ id: versionId, status: 'draft' });
  });

  it('lets the customer accept it, once: the handyman stays the approver and the old quote is superseded', async () => {
    const { versionId, jobId } = await draftedJob();
    const standing = await approveOrEditQuote(t.db, seeded.first, { versionId, byPartyId: handyman() });
    expect(standing.status).toBe('approved');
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
      approvedBy: partyActor(handyman()),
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
    const { versionId, jobId } = await draftedJob();
    await approveOrEditQuote(t.db, seeded.first, { versionId, byPartyId: handyman() });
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
      byPartyId: handyman(),
      kind: 'extra_work',
      edit: found('extra-open', 30),
    });
    const approved = await approveOrEditQuote(t.db, seeded.first, { versionId, byPartyId: handyman() });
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
  const handyman = () => seeded.first.parties.contractor;

  it('records a time that moved, including one that is held, and nothing when the time did not', async () => {
    const unchanged = await draftedJob();
    await approveOrEditQuote(t.db, seeded.first, { versionId: unchanged.versionId, byPartyId: handyman() });
    expect(await adjustmentsFor(seeded.first, unchanged.jobId)).toEqual([]);

    const stepped = await draftedJob();
    const inside = await approveOrEditQuote(t.db, seeded.first, {
      versionId: stepped.versionId,
      byPartyId: handyman(),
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
      byPartyId: handyman(),
      edit: { lines: [{ lineKey: 'line_1', materials: [{ skuCode: 'MAT-PTFE', quantity: 1 }] }] },
    });
    expect(await adjustmentsFor(seeded.first, materials.jobId)).toEqual([]);

    const outside = await draftedJob();
    const held = await approveOrEditQuote(t.db, seeded.first, {
      versionId: outside.versionId,
      byPartyId: handyman(),
      edit: { lines: [{ lineKey: 'line_1', minutes: 90 }] },
      sentToOperator: ['line_1'],
    });
    expect(held.status).toBe('held');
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
  const handyman = () => seeded.first.parties.contractor;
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
      byPartyId: handyman(),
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
        byPartyId: handyman(),
        edit: withReceipt(randomUUID()),
      }),
    ).rejects.toBeInstanceOf(QuoteEditRejectedError);
  });

  it('keeps the flag when the quote is held for Ben and he later approves it', async () => {
    const { jobId, versionId } = await draftedJob();
    const documentId = await fileReceipt(seeded.first, jobId);
    const held = await approveOrEditQuote(t.db, seeded.first, {
      versionId,
      byPartyId: handyman(),
      edit: withReceipt(documentId, 90),
      sentToOperator: ['line_1'],
    });
    expect(held.status).toBe('held');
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

describe('sending the approved quote', () => {
  it('preserves free-text quote delivery within an open WhatsApp session', async () => {
    const { jobId, quoteId, versionId: draftId } = await draftedJob();
    expect(await withBusiness(t.db, seeded.first, (scope) => lastSentQuote(scope, quoteId))).toBeNull();
    const { versionId } = await approveOrEditQuote(t.db, seeded.first, {
      versionId: draftId,
      byPartyId: seeded.first.parties.contractor,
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

  /** An instant version approved and sent inside her window, its words written by `compose`. */
  const sendInstant = async (compose?: (facts: QuoteMessageFacts) => Promise<string>) => {
    const { jobId, quoteId, versionId: draftId } = await draftedJob();
    await withBusiness(t.db, seeded.first, (scope) =>
      overrideInstantPrice(scope, { jobId, instant: true, by: TEST }),
    );
    const { versionId } = await approveOrEditQuote(t.db, seeded.first, {
      versionId: draftId,
      byPartyId: seeded.first.parties.contractor,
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
    expect(wire.template).toBeUndefined();
    expect(wire.body).toMatch(
      /^Hi \S+ 👋\n\nComposed words\.\n\n👉 See your quote: https:\/\/quotes\.example\.invalid\/q\/\S+\n\nHandy Services$/,
    );
    expect(delivered).toMatchObject({ outcome: 'sent', sent: { body: wire.body } });
  });

  it('sends the short fixed message when the composer fails, is not wired, or drops the link', async () => {
    const short =
      /^Hi \S+ 👋\n\n👉 See your quote: https:\/\/quotes\.example\.invalid\/q\/\S+\n\nHandy Services$/;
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
        byPartyId: seeded.first.parties.contractor,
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
        /^Hi \S+, your quote for tap and shelves is ready\. It has an instant fixed price you can book now\.$/,
      );
      await approve({});
    });

    it('falls back to the approved quote-ready link template while the new one waits on Meta', async () => {
      const { wire } = await deliver(true);
      expect(wire.template?.id).toBe(APPROVED_TEMPLATES.quote_ready_link!.id);
      expect(wire.body).toMatch(/^Hi [^,]+, your quote is ready\. Everything is on the link/);
    });

    it('never sends the instant-price template for a quote without an instant price', async () => {
      await approve({ [QUOTE_READY_TEMPLATE]: { approved: true, id: SID } });
      const { wire } = await deliver(false);
      expect(wire.template?.id).toBe(APPROVED_TEMPLATES.quote_ready_link!.id);
      await approve({});
    });
  });

  it('offers a call with whoever does the job on a quote at or over the threshold, while the house rules say so (D4)', async () => {
    const send = async (threshold: number, line: boolean) => {
      await withBusiness(t.db, seeded.first, async (scope) => {
        await writeSetting(scope, { key: 'calls.offer_threshold_pence', value: threshold, by: TEST });
        await writeSetting(scope, { key: 'calls.quote_call_line', value: line, by: TEST });
      });
      const { jobId, quoteId, versionId: draftId } = await draftedJob();
      const { versionId } = await approveOrEditQuote(t.db, seeded.first, {
        versionId: draftId,
        byPartyId: seeded.first.parties.contractor,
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
    const low = await send(10_000, true);
    expect(low.total).toBeGreaterThanOrEqual(10_000);
    expect(low.body).toMatch(/whoever is doing the job will give you a ring\.\n\nHandy Services$/);
    expect(low.body).not.toMatch(/£/);
    const high = await send(200_000, true);
    expect(high.total).toBeLessThan(200_000);
    expect(high.body).not.toContain(QUOTE_CALL_LINE);
    expect(high.body.endsWith('\n\nHandy Services')).toBe(true);
    expect((await send(10_000, false)).body).not.toContain(QUOTE_CALL_LINE);
  });

  it('queues the link again when it does not go, and the retry sends it once under a fresh key', async () => {
    const { jobId, quoteId, versionId: draftId } = await draftedJob();
    const { versionId } = await approveOrEditQuote(t.db, seeded.first, {
      versionId: draftId,
      byPartyId: seeded.first.parties.contractor,
    });
    const input = { jobId, quoteId, versionId, publicSiteOrigin: 'https://quotes.example.invalid' };
    // Every channel is down for the first try.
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
    expect(
      await deliverApprovedQuote(t.db, seeded.first, { ...input, providers: down, now: new Date() }),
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
    await approveOrEditQuote(t.db, seeded.first, { versionId, byPartyId: seeded.first.parties.contractor });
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
      byPartyId: seeded.first.parties.contractor,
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
      byPartyId: business().parties.contractor,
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
        `Hi there, your quote for your job is ready. It has an instant fixed price you can book now. See your quote: ${await quote.link()}`,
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

describe('answered pay snapshots', () => {
  it.each(['extra_work', 'quote_edit'] as const)(
    'preserves share and VAT through held %s approval',
    async (kind) => {
      const business = seeded.first;
      const initial = (await withBusiness(t.db, business, loadPricingSettings)).settings;
      try {
        await setPricingSetting(business, 'handymanLabourSharePercent', 70);
        await setPricingSetting(business, 'vatStandardRateBps', 2000);
        const drafted = await draftedJob();
        const approved = await approveOrEditQuote(t.db, business, {
          versionId: drafted.versionId,
          byPartyId: business.parties.contractor,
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
          // A quote edit by him changes times only (PRD requirement 17). Adding work is extra work.
          // Either way the time is his; sending the line to Ben is what holds it.
          edit: {
            lines:
              kind === 'extra_work'
                ? [
                    { lineKey: 'line_1', minutes: 90 },
                    {
                      lineKey: 'patch',
                      add: { title: 'Paint a patch', category: 'painting' as const, minutes: 20 },
                    },
                  ]
                : [{ lineKey: 'line_1', minutes: 240 }],
          },
          sentToOperator: ['line_1'],
        };
        const preview = await previewQuoteEdit(t.db, business, input);
        const held = await approveOrEditQuote(t.db, business, input);
        expect(held.status).toBe('held');
        const before = await version(business, held.versionId);
        expect(before.pricing).toMatchObject({ handymanLabourSharePercent: 70 });
        expect(before.lines.find((line) => line.lineKey === 'line_1')!.vatRateBps).toBe(2000);
        if (kind === 'extra_work')
          expect(before.lines.find((line) => line.lineKey === 'patch')!.vatRateBps).toBe(0);
        expect(preview.payPence).toBe(
          handymanPayOf(
            before.lines.filter((line) => line.status !== 'declined'),
            70,
          ),
        );
        const decided = await decideHeldQuote(t.db, business, {
          versionId: held.versionId,
          byPartyId: business.parties.operator,
          decision: 'approve',
        });
        expect(decided.status).toBe(kind === 'extra_work' ? 'offered' : 'approved');
        const after = await version(business, decided.versionId);
        expect(after.pricing).toMatchObject({ handymanLabourSharePercent: 70 });
        expect(payOf(after, 60)).toBe(preview.payPence);
        if (kind === 'extra_work') {
          await acceptOfferedQuote(t.db, business, {
            versionId: after.id,
            byPartyId: business.parties.customer,
          });
          expect(payOf(await version(business, after.id), 60)).toBe(preview.payPence);
        }
      } finally {
        await setPricingSetting(business, 'handymanLabourSharePercent', initial.handymanLabourSharePercent);
        await setPricingSetting(business, 'vatStandardRateBps', initial.vatStandardRateBps);
      }
    },
  );
});

it('preserves an approved price after scope withdrawal, bars new delivery, and returns an earlier send receipt truthfully', async () => {
  const first = await draftedJob();
  await approveOrEditQuote(t.db, seeded.first, {
    versionId: first.versionId,
    byPartyId: seeded.first.parties.contractor,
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
    byPartyId: seeded.first.parties.contractor,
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
    byPartyId: seeded.first.parties.contractor,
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
  /** The page's first day is tomorrow: inside the week, so the page promises done within 7 days. */
  const withinWeek = { day: '2026-10-08', withinWindow: true };
  it("is the founder's quote-ready message with an instant price", () => {
    expect(
      quoteReadyWords({
        firstName: 'Priya',
        job: 'kitchen tap',
        instant: true,
        start: withinWeek,
        link,
        callLine: null,
      }),
    ).toBe(
      [
        'Hi Priya 👋',
        'Your quote for the *kitchen tap* is ready.',
        "It's a *fixed price* you can book now, done within 7 days. No visit needed.",
        `👉 See your quote: ${link}`,
        'Handy Services',
      ].join('\n\n'),
    );
  });

  // The words say what the quote page does (30 Nov 2026): done within 7 days only while the page's
  // first day is inside the week; otherwise that day, as the page writes it, or no dates online.
  it('names the earliest start past the week, and no dates where the page has none', () => {
    const words = (start: { day: string; withinWindow: boolean } | null) =>
      quoteReadyWords({ firstName: 'Priya', job: null, instant: true, start, link, callLine: null });
    expect(words({ day: '2026-10-19', withinWindow: false })).toContain(
      "It's a *fixed price* you can book now, earliest start Mon 19 Oct. No visit needed.",
    );
    expect(words(null)).toContain(
      "It's a *fixed price*, no visit needed. We have no dates to show online just now: message us and we will find you one.",
    );
    expect(`${words({ day: '2026-10-19', withinWindow: false })} ${words(null)}`).not.toMatch(/7 days/);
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
