/**
 * Big or complex prices, and a tenant's own. Under the approved plan for quotes to send themselves
 * (December 2026), which keeps no big or complex quote for a person until there is a handover plan,
 * Handy's draft goes at once whatever its size, unless a tenant would be the one to pay it. What is read on it still badges the job (ruling 251), and a price held from
 * before (ruling 159) can still be changed and passed by the operator, and the operator's own typed
 * price, including his redraft of an accepted quote whose work changed (desk rulebook A13), goes as
 * he typed it. An embedded Postgres; no model is called.
 */
import { and, eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { exceptionKey, partyActor, systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, type BusinessScope } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { createCaseFile, listOpenExceptions } from '@handy-os/desk';
import { openConversation } from '@handy-os/desk/testing';
import {
  addHome,
  addIdentifier,
  addLandlord,
  endTenancy,
  partyForTypedPhone,
  PermissionDeniedError,
} from '@handy-os/identity';
import {
  acceptOfferedQuote,
  approveForPicks,
  draftAgentQuote,
  PICKS_APPROVER,
  priceManualQuote,
  QuoteEditRejectedError,
  redraftAcceptedQuote,
  releaseHeldPrice,
  reviewQuoteScope,
  reviseHeldPrice,
  startManualQuote,
  type AgentDraftInput,
} from './price-writer';
import { quotePricedBy } from './picks';
import { acceptedPriceOf, loadCurrentQuoteVersions, loadQuoteForJob, loadQuoteVersion } from './quotes';
import { jobAwaitsReview, keepAnEyeOf, quoteReviewReasons, reviewOf } from './review';
import { addSeedHandymanTrades, holdAsBefore } from './testing';

const TEST = systemActor('test');
let t: TestDatabase;
let business: SeededBusiness;
beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
  await addSeedHandymanTrades(t.db, business, ['carpentry', 'flooring', 'shelving']);
});
afterAll(() => t.close());

const inBusiness = <T>(work: (scope: BusinessScope) => Promise<T>) => withBusiness(t.db, business, work);

/** A new person to be one test's customer, so no company or conversation carries into another. */
async function newCustomer(): Promise<string> {
  const partyId = randomUUID();
  await inBusiness(async (scope) => {
    await scope.tx.insert(schema.parties).values({
      id: partyId,
      businessId: scope.businessId,
      kind: 'person',
      displayName: 'Ada Example',
      createdFrom: 'whatsapp',
    });
    await appendEvent(scope, {
      type: 'party.created',
      actor: TEST,
      subjectId: partyId,
      payload: { kind: 'person', createdFrom: 'whatsapp' },
      idempotencyKey: `test:party:${partyId}`,
      partyId,
    });
  });
  return partyId;
}

async function newJob(options: { customer?: string; asked?: number } = {}): Promise<string> {
  const customer = options.customer ?? business.parties.customer;
  return inBusiness(async (scope) => {
    const objectiveId = randomUUID();
    await scope.tx.insert(schema.objectives).values({
      id: objectiveId,
      businessId: scope.businessId,
      title: 'Work at home',
      requestedByPartyId: customer,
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
      customerPartyId: customer,
      stage: 'scoping',
      ...(options.asked
        ? {
            scope: {
              lines: Array.from({ length: options.asked }, (_, n) => ({ lineId: `asked-${n + 1}` })),
            },
          }
        : {}),
    });
    await appendEvent(scope, {
      type: 'job.created',
      actor: TEST,
      subjectId: jobId,
      payload: { objectiveId, stage: 'scoping' },
      idempotencyKey: `test:job:${jobId}`,
      jobId,
    });
    return jobId;
  });
}

/** The job's open conversation, opened on these words, with what the desk has read of the customer. */
async function converse(
  jobId: string,
  customer: string,
  text: string,
  read: {
    companyName?: string;
    place?: 'own_home' | 'landlord' | 'managing_agent' | 'business_premises';
  } = {},
) {
  const { file } = openConversation(
    { personId: customer, text },
    { newId: (prefix) => (prefix === 'case' ? randomUUID() : `${prefix}_${randomUUID()}`) },
  );
  if (read.companyName) file.parties[0]!.companyName = read.companyName;
  if (read.place)
    file.context = {
      signals: [],
      marks: [],
      reading: {
        n: 1,
        at: new Date().toISOString(),
        property: { value: read.place, confidence: 1, decided: true },
        need: { value: 'none', confidence: 0, decided: false },
        rulesVersion: 2,
        signalIds: [],
      },
    };
  await inBusiness((scope) =>
    createCaseFile(scope, {
      file,
      conversationId: business.conversationId,
      partyId: customer,
      jobId,
      by: TEST,
    }),
  );
}

type Line = AgentDraftInput['lines'][number];

const line = (n: number, minutes: number, overrides: Partial<Line> = {}): Line => ({
  lineKey: `line-${n}`,
  description: `Rehang internal door ${n}`,
  category: 'carpentry',
  minutes,
  materials: [],
  confidence: 0.9,
  assumptions: ['The frame is sound'],
  ...overrides,
});

/** One line of an hour and a half: under every trigger. */
const SMALL = [line(1, 90)];
/** Two lines inside one day, priced past £500. */
const BIG = [line(1, 220), line(2, 220)];

const draft = (jobId: string, lines: Line[], overrides: Partial<AgentDraftInput> = {}) =>
  draftAgentQuote(t.db, business, {
    jobId,
    pricedForPartyId: null,
    lines,
    openQuestions: [],
    explanation: 'We will do the work listed.',
    flexDays: {},
    attemptKey: `test:${jobId}:${randomUUID()}`,
    scopeConfident: true,
    scopeNote: 'Standard work.',
    ...overrides,
  });

const versionOf = async (versionId: string) =>
  (await inBusiness((scope) => loadQuoteVersion(scope, versionId)))!;

const linksQueued = async (jobId: string) =>
  (
    await t.admin<{ payload: { versionId: string } }>(
      `select payload from queue.jobs where business_id = $1 and type = 'quote.send_link' and payload->>'jobId' = $2`,
      [business.businessId, jobId],
    )
  ).map((row) => row.payload.versionId);

const reviewCards = async (jobId: string) =>
  (await inBusiness(listOpenExceptions)).filter((row) => row.key === exceptionKey.quoteReview(jobId));

const eventsOf = async (jobId: string, type: string) =>
  t.admin<{ subject_id: string; actor: string; payload: Record<string, unknown> }>(
    `select subject_id, actor, payload from events where business_id = $1 and job_id = $2 and type = $3 order by occurred_at, id`,
    [business.businessId, jobId, type],
  );

const ben = () => business.parties.operator;

const reasonsOf = async (versionId: string) => {
  const version = await versionOf(versionId);
  return inBusiness((scope) => quoteReviewReasons(scope, version));
};

/** A price held for the operator, as one drafted before big or complex ones were sent. */
async function heldFromBefore(jobId: string, lines: Line[] = BIG, overrides: Partial<AgentDraftInput> = {}) {
  const drafted = await draft(jobId, lines, { surveyNeeded: true, ...overrides, awaitingAnswers: true });
  await holdAsBefore(t.db, business, drafted.versionId);
  return drafted;
}

/** The draft went at once, as Handy's price, with nobody asked. */
async function expectSent(jobId: string, versionId: string) {
  const version = await versionOf(versionId);
  expect(version).toMatchObject({ status: 'approved', approvedBy: PICKS_APPROVER });
  expect(reviewOf(version.pricing)).toBeNull();
  expect(await linksQueued(jobId)).toEqual([versionId]);
  expect(await reviewCards(jobId)).toEqual([]);
}

describe('a price goes at once, whatever its size', () => {
  it('sends a draft priced past £500 at once, with no hold, card or reason', async () => {
    const jobId = await newJob();
    const { versionId } = await draft(jobId, BIG);
    expect((await versionOf(versionId)).totalPence).toBeGreaterThanOrEqual(50_000);
    expect(await reasonsOf(versionId)).toEqual([]);
    await expectSent(jobId, versionId);
    expect(await eventsOf(jobId, 'quote.version_held_for_review')).toEqual([]);
  });

  it('sells a small one-line draft at once, as before', async () => {
    const jobId = await newJob();
    const { versionId } = await draft(jobId, SMALL);
    expect((await versionOf(versionId)).totalPence).toBeLessThan(50_000);
    await expectSent(jobId, versionId);
  });

  it('passes a price held from before as the system, closing its card, and never says a person did', async () => {
    const jobId = await newJob();
    const { versionId } = await heldFromBefore(jobId);
    expect(await reviewCards(jobId)).toHaveLength(1);
    expect(await inBusiness((scope) => approveForPicks(scope, versionId))).toBe(true);
    const version = await versionOf(versionId);
    expect(version).toMatchObject({ status: 'approved', approvedBy: PICKS_APPROVER });
    expect(reviewOf(version.pricing)?.releasedBy).toBeUndefined();
    expect(quotePricedBy(version)).not.toBe('person');
    expect(await reviewCards(jobId)).toEqual([]);
    expect(await eventsOf(jobId, 'quote.version_review_released')).toMatchObject([
      { subject_id: versionId, actor: PICKS_APPROVER },
    ]);
  });

  it.each([
    [
      'five lines',
      'many_lines',
      async () => ({ jobId: await newJob() }),
      [1, 2, 3, 4, 5].map((n) => line(n, 20)),
    ],
    ['five separate jobs', 'many_jobs', async () => ({ jobId: await newJob({ asked: 5 }) }), SMALL],
    ['a survey', 'survey_needed', async () => ({ jobId: await newJob(), surveyNeeded: true }), SMALL],
  ] as const)('sends a small price that needs %s', async (_name, reason, setUp, lines) => {
    const { jobId, ...overrides } = await setUp();
    const { versionId } = await draft(jobId, [...lines], overrides);
    expect(await reasonsOf(versionId)).toEqual([reason]);
    await expectSent(jobId, versionId);
  });

  it('reads floor work with no measurements from the customer’s own words, and sends it', async () => {
    const floor = [line(1, 90, { description: 'Lay laminate flooring in the hall', category: 'flooring' })];
    const [unmeasured, measured] = [await newCustomer(), await newCustomer()];
    const first = await newJob({ customer: unmeasured });
    await converse(first, unmeasured, 'Can you lay laminate in our hall?');
    const second = await newJob({ customer: measured });
    await converse(second, measured, 'Can you lay laminate in our hall? It is 4m x 1.2m');

    const unsized = await draft(first, floor);
    expect(await reasonsOf(unsized.versionId)).toEqual(['unmeasured_area']);
    await expectSent(first, unsized.versionId);
    const sized = await draft(second, floor);
    expect(await reasonsOf(sized.versionId)).toEqual([]);
  });

  // Either-or quote lines (the captain's choice: the customer keeps one): a price is big or complex
  // whichever way the customer may keep it.
  const option = (n: number, of: number, minutes: number, overrides: Partial<Line> = {}): Line =>
    line(n, minutes, { description: `Replace internal door ${of}`, insteadOf: `line-${of}`, ...overrides });

  it.each([
    [
      'one option is floor work with no measurements',
      [line(1, 90), option(2, 1, 90, { description: 'Lay new floorboards', category: 'flooring' })],
      'unmeasured_area',
    ],
  ] as const)('reads a draft as big or complex when %s, and sends it', async (_when, lines, reason) => {
    const jobId = await newJob();
    const { versionId } = await draft(jobId, [...lines]);
    expect(await reasonsOf(versionId)).toEqual([reason]);
    await expectSent(jobId, versionId);
  });

  it('sends a redraft of a price held from before, and closes its card', async () => {
    const jobId = await newJob();
    await heldFromBefore(jobId);
    const redraft = await draft(jobId, [line(1, 230), line(2, 230)]);
    await expectSent(jobId, redraft.versionId);
  });
});

// The approved landlord plan (homes) and the founder's answer under the plan for quotes to send
// themselves (December 2026): tenants never pay. A repair that can become the landlord's does, so a
// price still on a tenant's own job reaches nobody unchecked.
describe('a tenant’s home', () => {
  async function newTenant(): Promise<{ customer: string; endIt: () => Promise<void> }> {
    const writing = { by: TEST, createdFrom: 'staff' as const };
    const tenant = { name: 'Sam Example', phone: '+447700900911' };
    return inBusiness(async (scope) => {
      const { landlordId } = await addLandlord(scope, {
        ...writing,
        name: 'Robin Example',
        phone: '+447700900912',
        kind: 'landlord',
      });
      await addHome(scope, {
        ...writing,
        landlordId,
        address: '3 Test Road, Beeston, NG9 2AB',
        tenants: [tenant],
      });
      const { partyId } = await partyForTypedPhone(scope, { ...writing, ...tenant });
      const [tenancy] = await scope.tx
        .select({ id: schema.tenancies.id })
        .from(schema.tenancies)
        .where(
          and(eq(schema.tenancies.businessId, scope.businessId), eq(schema.tenancies.tenantPartyId, partyId)),
        );
      return {
        customer: partyId,
        endIt: () => inBusiness((s) => endTenancy(s, { tenancyId: tenancy!.id, by: TEST })).then(() => {}),
      };
    });
  }

  it('holds even a small price from a tenant, and sells to them once they have moved out', async () => {
    const tenant = await newTenant();
    const jobId = await newJob({ customer: tenant.customer });
    const { versionId } = await draft(jobId, SMALL);
    expect(await versionOf(versionId)).toMatchObject({ status: 'draft', approvedBy: null });
    expect(reviewOf((await versionOf(versionId)).pricing)?.reasons).toEqual(['tenant_home']);
    expect(await linksQueued(jobId)).toEqual([]);

    await tenant.endIt();
    const later = await newJob({ customer: tenant.customer });
    const sold = await draft(later, SMALL);
    await expectSent(later, sold.versionId);
  });
});

describe('the operator decides a price held from before', () => {
  const release = (versionId: string, byPartyId = ben()) =>
    releaseHeldPrice(t.db, business, { versionId, byPartyId });

  it('sends it on their pass, as Handy’s own price, and closes the card', async () => {
    const jobId = await newJob();
    const { versionId } = await heldFromBefore(jobId);
    await release(versionId);
    const version = await versionOf(versionId);
    expect(version).toMatchObject({ status: 'approved', approvedBy: PICKS_APPROVER });
    expect(reviewOf(version.pricing)?.releasedBy).toBe(partyActor(ben()));
    // A customer who asks who priced it is told a person checked it, which is true only now.
    expect(quotePricedBy(version)).toBe('person');
    expect(await linksQueued(jobId)).toEqual([versionId]);
    expect(await reviewCards(jobId)).toEqual([]);
    expect(await inBusiness((scope) => jobAwaitsReview(scope, jobId))).toBe(false);
    expect(await eventsOf(jobId, 'quote.version_review_released')).toMatchObject([
      { subject_id: versionId, actor: partyActor(ben()) },
    ]);
    await expect(release(versionId)).rejects.toThrow(QuoteEditRejectedError);
  });

  it('refuses anyone without the operator’s approval, and sends nothing', async () => {
    const jobId = await newJob();
    const { versionId } = await heldFromBefore(jobId);
    const handyman = business.parties.contractor;
    await expect(release(versionId, handyman)).rejects.toThrow(PermissionDeniedError);
    await expect(
      reviseHeldPrice(t.db, business, {
        versionId,
        byPartyId: handyman,
        edit: { lines: [{ lineKey: 'line-1', minutes: 100 }] },
      }),
    ).rejects.toThrow(PermissionDeniedError);
    expect(await linksQueued(jobId)).toEqual([]);
    expect(await reviewCards(jobId)).toHaveLength(1);
  });

  it('holds their change again until they pass the new price', async () => {
    const jobId = await newJob();
    const { versionId } = await heldFromBefore(jobId);
    const before = await versionOf(versionId);
    const changed = await reviseHeldPrice(t.db, business, {
      versionId,
      byPartyId: ben(),
      edit: { lines: [{ lineKey: 'line-2', remove: true }] },
    });
    expect(changed.versionId).not.toBe(versionId);
    expect(changed.totalPence).toBeLessThan(before.totalPence);
    const next = await versionOf(changed.versionId);
    expect(next).toMatchObject({ status: 'draft', approvedBy: null });
    expect(next.lines.map((each) => each.lineKey)).toEqual(['line-1']);
    expect(await linksQueued(jobId)).toEqual([]);
    expect(await reviewCards(jobId)).toMatchObject([
      { context: { review: { quoteVersionId: changed.versionId } } },
    ]);
    // The price they saw before the change no longer stands.
    await expect(release(versionId)).rejects.toThrow();
    await release(changed.versionId);
    expect(await linksQueued(jobId)).toEqual([changed.versionId]);
  });
});

describe('the operator’s own manual price', () => {
  it.each([
    ['floor work with no size', {}, 'Lay laminate flooring in the hall', 'flooring', '+447700900351'],
    ['five separate jobs', { asked: 5 }, 'Put up shelves', 'shelving', '+447700900352'],
  ] as const)(
    'is bookable at once and badged from the job as it stands: %s',
    async (_name, job, title, category, phone) => {
      const customer = await newCustomer();
      // Ben's quote goes only to a customer who can be reached.
      await inBusiness((scope) =>
        addIdentifier(scope, {
          partyId: customer,
          address: { kind: 'phone_e164', value: phone },
          source: 'seed',
          by: TEST,
        }),
      );
      const jobId = await newJob({ ...job, customer });
      await converse(jobId, customer, 'Can you help in our hall?');
      // Under two days' work, so only the job's own facts make it complex.
      const request = {
        jobs: [
          {
            lineKey: 'work',
            title,
            category,
            minutes: 300,
            materials: [],
            steps: [],
            assumptions: [],
            notIncluded: [],
          },
        ],
      };
      {
        const preview = await priceManualQuote(t.db, business, { jobId, byPartyId: ben(), request });
        const { versionId } = await startManualQuote(t.db, business, {
          jobId,
          byPartyId: ben(),
          request,
          previewKey: preview.previewKey,
        });
        expect(await versionOf(versionId)).toMatchObject({ status: 'approved', approvedBy: PICKS_APPROVER });
        expect(await linksQueued(jobId)).toEqual([versionId]);
        expect(await reviewCards(jobId)).toEqual([]);
        const badges = await inBusiness(async (scope) =>
          keepAnEyeOf(
            scope,
            [{ jobId, customerPartyId: customer }],
            await loadCurrentQuoteVersions(scope, [jobId]),
          ),
        );
        expect(badges.get(jobId)).toEqual(['complex']);
      }
    },
  );
});

// R15 Q01 and Q03 (frozen fixture handy-os-r15-public-fixtures-v1, steps s04 to s06, the same in both;
// their s01 model failures cannot arise on an accepted quote, which no model redrafts), the captain's
// choice of 30 Dec 2026 to build it, and desk rulebook A13. The fixture's accepted version 4 at
// £97.00 is the first price here, its scope 6 the scope that price describes, and scope 7 the job's
// after the change; its redraft at £114.00 is the next version.
describe('an accepted quote whose work changed', () => {
  const ACCEPTED_PENCE = 9_700;
  const REDRAFT_PENCE = 11_400;
  const shelf = (typedPricePence: number) => ({
    jobs: [
      {
        lineKey: 'brackets',
        title: 'Fit a pair of shelf brackets to a brick wall',
        category: 'shelving' as const,
        minutes: 60,
        materials: [],
        steps: [],
        assumptions: ['The customer supplies the brackets'],
        notIncluded: [],
        typedPricePence,
      },
    ],
  });

  /** A job whose customer accepted Ben's price of £97.00, as the fixture seeds it. */
  async function acceptedJob(phone: string) {
    const customer = await newCustomer();
    await inBusiness((scope) =>
      addIdentifier(scope, {
        partyId: customer,
        address: { kind: 'phone_e164', value: phone },
        source: 'seed',
        by: TEST,
      }),
    );
    const jobId = await newJob({ customer });
    await converse(jobId, customer, 'Can you put two shelf brackets up?');
    const request = shelf(ACCEPTED_PENCE);
    const preview = await priceManualQuote(t.db, business, { jobId, byPartyId: ben(), request });
    const sent = await startManualQuote(t.db, business, {
      jobId,
      byPartyId: ben(),
      request,
      previewKey: preview.previewKey,
    });
    await inBusiness(async (scope) => {
      const [job] = await scope.tx
        .select({ stage: schema.jobs.stage })
        .from(schema.jobs)
        .where(eq(schema.jobs.id, jobId));
      await scope.tx.update(schema.jobs).set({ stage: 'accepted' }).where(eq(schema.jobs.id, jobId));
      await appendEvent(scope, {
        type: 'job.stage_changed',
        actor: TEST,
        subjectId: jobId,
        payload: { from: job!.stage, to: 'accepted' },
        idempotencyKey: `test:accepted:${jobId}`,
        jobId,
      });
    });
    return { jobId, customer, acceptedId: sent.versionId };
  }

  const versionsOf = async (jobId: string) =>
    (
      await t.admin<{ id: string }>(
        `select v.id from quote_versions v join quotes q on q.business_id = v.business_id and q.id = v.quote_id
         where v.business_id = $1 and q.job_id = $2`,
        [business.businessId, jobId],
      )
    ).map((row) => row.id);

  it('refuses a redraft of the scope it moved on from, previews and offers one of the scope now, and keeps the accepted price until the customer accepts the new one', async () => {
    const { jobId, customer, acceptedId } = await acceptedJob('+447700900361');
    const accepted = await versionOf(acceptedId);
    expect(accepted.totalPence).toBe(ACCEPTED_PENCE);
    const staleScope = accepted.scopeVersion;
    // The customer's change after acceptance moves the job to a new scope.
    await inBusiness((scope) => reviewQuoteScope(scope, { jobId, turnId: randomUUID(), by: TEST }));
    const scopeNow = staleScope + 1;
    // The quote as it stands reads the new scope only, and finds no price at all.
    expect((await inBusiness((scope) => loadQuoteForJob(scope, jobId)))?.current).toBeNull();
    const acceptedPrice = {
      versionId: acceptedId,
      versionNo: accepted.versionNo,
      totalPence: ACCEPTED_PENCE,
      depositPence: accepted.depositPence,
      scopeVersion: staleScope,
    };
    expect(await inBusiness((scope) => acceptedPriceOf(scope, jobId))).toEqual(acceptedPrice);
    const written = await versionsOf(jobId);
    const links = await linksQueued(jobId);
    const redraft = (scopeVersion: number, previewKey?: string) =>
      redraftAcceptedQuote(t.db, business, {
        jobId,
        byPartyId: ben(),
        request: shelf(REDRAFT_PENCE),
        scopeVersion,
        ...(previewKey ? { previewKey } : {}),
      });

    // s04: priced on the scope it moved on from, nothing is priced or written.
    expect(await redraft(staleScope)).toEqual({
      decision: 'stale_scope',
      scopeVersion: scopeNow,
      accepted: acceptedPrice,
    });
    expect(await versionsOf(jobId)).toEqual(written);

    // s05: priced on the scope now, at the typed price, with nothing written and nothing sent.
    const previewed = await redraft(scopeNow);
    if (previewed.decision !== 'previewed') throw new Error(previewed.decision);
    expect(previewed.preview).toMatchObject({ totalPence: REDRAFT_PENCE, canSend: true, held: null });
    expect(previewed.accepted).toEqual(acceptedPrice);
    expect(await versionsOf(jobId)).toEqual(written);

    // s06: approved, it is offered as the next version, sends nothing, and the accepted price stands.
    const offered = await redraft(scopeNow, previewed.preview.previewKey);
    expect(offered).toMatchObject({
      decision: 'offered',
      versionNo: accepted.versionNo + 1,
      totalPence: REDRAFT_PENCE,
      created: true,
      accepted: acceptedPrice,
    });
    if (offered.decision !== 'offered') throw new Error(offered.decision);
    expect(await versionOf(offered.versionId)).toMatchObject({
      status: 'offered',
      approvedBy: partyActor(ben()),
      scopeVersion: scopeNow,
    });
    expect(await redraft(scopeNow, previewed.preview.previewKey)).toEqual({ ...offered, created: false });
    expect(await linksQueued(jobId)).toEqual(links);
    expect(await inBusiness((scope) => acceptedPriceOf(scope, jobId))).toEqual(acceptedPrice);

    // The customer accepts it, and it is the price they accepted.
    await acceptOfferedQuote(t.db, business, { versionId: offered.versionId, byPartyId: customer });
    expect(await inBusiness((scope) => acceptedPriceOf(scope, jobId))).toEqual({
      versionId: offered.versionId,
      versionNo: offered.versionNo,
      totalPence: REDRAFT_PENCE,
      depositPence: offered.depositPence,
      scopeVersion: scopeNow,
    });
    expect((await versionOf(acceptedId)).status).toBe('superseded');
  });

  it('has nothing to redraft where the work is what the customer accepted', async () => {
    const { jobId, acceptedId } = await acceptedJob('+447700900362');
    const accepted = await versionOf(acceptedId);
    const written = await versionsOf(jobId);
    expect(
      await redraftAcceptedQuote(t.db, business, {
        jobId,
        byPartyId: ben(),
        request: shelf(REDRAFT_PENCE),
        scopeVersion: accepted.scopeVersion,
      }),
    ).toMatchObject({ decision: 'scope_unchanged', accepted: { versionId: acceptedId } });
    expect(await versionsOf(jobId)).toEqual(written);
  });
});

describe('the keep-an-eye badge', () => {
  const badgeOf = (jobId: string, customerPartyId: string) =>
    inBusiness(async (scope) =>
      (
        await keepAnEyeOf(scope, [{ jobId, customerPartyId }], await loadCurrentQuoteVersions(scope, [jobId]))
      ).get(jobId),
    );

  /** A job with a conversation and a small price, sold at once. */
  async function sold(read: Parameters<typeof converse>[3]) {
    const customer = await newCustomer();
    const jobId = await newJob({ customer });
    await converse(jobId, customer, 'Can you rehang a door?', read);
    const { versionId } = await draft(jobId, SMALL);
    return { jobId, customer, versionId };
  }

  // The founder's later answer on ruling 159: every landlord is badged, company or not.
  it.each([
    ['a company they named', { companyName: 'Example Joinery Ltd' }],
    ['a landlord naming no company', { place: 'landlord' }],
    ['a managing agent', { place: 'managing_agent' }],
    ['business premises', { place: 'business_premises' }],
  ] as const)('marks %s as commercial, selling at once with no card', async (_name, read) => {
    const { jobId, customer, versionId } = await sold(read);
    expect(await badgeOf(jobId, customer)).toEqual(['commercial']);
    expect(await versionOf(versionId)).toMatchObject({ status: 'approved' });
    expect((await inBusiness(listOpenExceptions)).filter((row) => row.jobId === jobId)).toEqual([]);
  });

  it('leaves a homeowner unmarked', async () => {
    const { jobId, customer } = await sold({ place: 'own_home' });
    expect(await badgeOf(jobId, customer)).toBeUndefined();
  });

  it('carries a company named on one of the customer’s jobs to their next', async () => {
    const { customer } = await sold({ companyName: 'Example Joinery Ltd' });
    const next = await newJob({ customer });
    expect(await badgeOf(next, customer)).toEqual(['commercial']);
  });

  it('names a complex job, held and after they pass', async () => {
    const jobId = await newJob();
    const { versionId } = await heldFromBefore(jobId, BIG, { surveyNeeded: true });
    expect(await badgeOf(jobId, business.parties.customer)).toEqual(['complex']);
    await releaseHeldPrice(t.db, business, { versionId, byPartyId: ben() });
    expect(await badgeOf(jobId, business.parties.customer)).toEqual(['complex']);
  });
});
