/**
 * The check before a big or complex price goes (the founder's ruling 159; "Ben checks Handy's price
 * first, then the link goes out"): which of Handy's drafts are held, what holding, changing and
 * passing one writes, and which jobs carry the keep-an-eye badge (ruling 251). An embedded
 * Postgres; no model is called.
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
  approveForPicks,
  draftAgentQuote,
  PICKS_APPROVER,
  priceManualQuote,
  QuoteEditRejectedError,
  releaseHeldPrice,
  reviseHeldPrice,
  startManualQuote,
  type AgentDraftInput,
} from './price-writer';
import { setQuotingSetting } from './quote-agent-settings';
import { quotePricedBy } from './picks';
import { loadCurrentQuoteVersions, loadQuoteVersion } from './quotes';
import { jobAwaitsReview, keepAnEyeOf, reviewOf } from './review';
import { addSeedHandymanTrades } from './testing';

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

describe('a big or complex price is held', () => {
  it('holds a draft over the money line: no link, a held event and a card', async () => {
    const jobId = await newJob();
    const { versionId } = await draft(jobId, BIG);
    const version = await versionOf(versionId);
    expect(version.totalPence).toBeGreaterThanOrEqual(50_000);
    expect(version).toMatchObject({ status: 'draft', approvedBy: null });
    expect(reviewOf(version.pricing)?.reasons).toEqual(['over_money_line']);
    expect(await linksQueued(jobId)).toEqual([]);
    expect(await inBusiness((scope) => jobAwaitsReview(scope, jobId))).toBe(true);
    expect(await reviewCards(jobId)).toMatchObject([
      {
        kind: 'held',
        reason: 'quote_review',
        context: { review: { quoteVersionId: versionId, reasons: ['over_money_line'] } },
      },
    ]);
    expect(await eventsOf(jobId, 'quote.version_held_for_review')).toMatchObject([
      { subject_id: versionId, actor: PICKS_APPROVER, payload: { reasons: ['over_money_line'] } },
    ]);
    expect(await inBusiness((scope) => approveForPicks(scope, versionId))).toBe(false);
  });

  it('sells a small one-line draft at once, as before', async () => {
    const jobId = await newJob();
    const { versionId } = await draft(jobId, SMALL);
    const version = await versionOf(versionId);
    expect(version.totalPence).toBeLessThan(50_000);
    expect(version).toMatchObject({ status: 'approved', approvedBy: PICKS_APPROVER });
    expect(await linksQueued(jobId)).toEqual([versionId]);
    expect(await reviewCards(jobId)).toEqual([]);
  });

  it('reads the money line from the setting, and keeps waiting on a price already held', async () => {
    const waiting = await newJob();
    const held = await draft(waiting, BIG);
    await inBusiness((scope) => setQuotingSetting(scope, 'quoting.review_line_pence', 100_000, TEST));
    try {
      const jobId = await newJob();
      const { versionId } = await draft(jobId, BIG);
      expect(await versionOf(versionId)).toMatchObject({ status: 'approved' });
      expect(await inBusiness((scope) => approveForPicks(scope, held.versionId))).toBe(false);
      expect(await linksQueued(waiting)).toEqual([]);
    } finally {
      await inBusiness((scope) => setQuotingSetting(scope, 'quoting.review_line_pence', 50_000, TEST));
    }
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
  ] as const)('holds a small price that needs %s', async (_name, reason, setUp, lines) => {
    const { jobId, ...overrides } = await setUp();
    const { versionId } = await draft(jobId, [...lines], overrides);
    const version = await versionOf(versionId);
    expect(version.totalPence).toBeLessThan(50_000);
    expect(reviewOf(version.pricing)?.reasons).toEqual([reason]);
    expect(await linksQueued(jobId)).toEqual([]);
  });

  it('holds floor work the customer gave no measurements for, read from their own words', async () => {
    const floor = [line(1, 90, { description: 'Lay laminate flooring in the hall', category: 'flooring' })];
    const [unmeasured, measured] = [await newCustomer(), await newCustomer()];
    const first = await newJob({ customer: unmeasured });
    await converse(first, unmeasured, 'Can you lay laminate in our hall?');
    const second = await newJob({ customer: measured });
    await converse(second, measured, 'Can you lay laminate in our hall? It is 4m x 1.2m');

    const held = await draft(first, floor);
    expect(reviewOf((await versionOf(held.versionId)).pricing)?.reasons).toEqual(['unmeasured_area']);
    const sold = await draft(second, floor);
    expect(await versionOf(sold.versionId)).toMatchObject({ status: 'approved' });
  });

  // Either-or quote lines (the captain's choice: the customer keeps one) meet ruling 159: a price
  // that is big or complex whichever way is checked, because the customer may keep it once sent.
  const option = (n: number, of: number, minutes: number, overrides: Partial<Line> = {}): Line =>
    line(n, minutes, { description: `Replace internal door ${of}`, insteadOf: `line-${of}`, ...overrides });

  it.each([
    ['one option is over the money line', [line(1, 90), option(2, 1, 440)], 'over_money_line'],
    [
      'two options kept together are over the money line',
      [line(1, 60), line(2, 60), option(3, 1, 230), option(4, 2, 230)],
      'over_money_line',
    ],
    [
      'one option is floor work with no measurements',
      [line(1, 90), option(2, 1, 90, { description: 'Lay new floorboards', category: 'flooring' })],
      'unmeasured_area',
    ],
  ] as const)('holds a draft when %s', async (_when, lines, reason) => {
    const jobId = await newJob();
    const { versionId } = await draft(jobId, [...lines]);
    const version = await versionOf(versionId);
    expect(version.totalPence).toBeLessThan(50_000);
    expect(reviewOf(version.pricing)?.reasons).toEqual([reason]);
    expect(await linksQueued(jobId)).toEqual([]);
  });

  it('closes the card when a redraft comes under every trigger, and sells it', async () => {
    const jobId = await newJob();
    await draft(jobId, BIG);
    const redraft = await draft(jobId, SMALL);
    expect(await versionOf(redraft.versionId)).toMatchObject({ status: 'approved' });
    expect(await reviewCards(jobId)).toEqual([]);
    expect(await linksQueued(jobId)).toEqual([redraft.versionId]);
  });

  it('moves the card to a redraft that is still held, so their pass sends the new price', async () => {
    const jobId = await newJob();
    await draft(jobId, BIG);
    const redraft = await draft(jobId, [line(1, 230), line(2, 230)]);
    expect(await reviewCards(jobId)).toMatchObject([
      { context: { review: { quoteVersionId: redraft.versionId } } },
    ]);
    await releaseHeldPrice(t.db, business, { versionId: redraft.versionId, byPartyId: ben() });
    expect(await linksQueued(jobId)).toEqual([redraft.versionId]);
  });
});

// Change 1 of the approved landlord plan (homes): tenants never pay, so no price reaches one unchecked.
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
    expect(await versionOf(sold.versionId)).toMatchObject({ status: 'approved', approvedBy: PICKS_APPROVER });
  });
});

describe('the operator decides a held price', () => {
  const release = (versionId: string, byPartyId = ben()) =>
    releaseHeldPrice(t.db, business, { versionId, byPartyId });

  it('sends it on their pass, as Handy’s own price, and closes the card', async () => {
    const jobId = await newJob();
    const { versionId } = await draft(jobId, BIG);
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
    const { versionId } = await draft(jobId, BIG);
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

  it('holds their change again, even under the money line, until they pass the new price', async () => {
    const jobId = await newJob();
    const { versionId } = await draft(jobId, BIG);
    const before = await versionOf(versionId);
    const changed = await reviseHeldPrice(t.db, business, {
      versionId,
      byPartyId: ben(),
      edit: { lines: [{ lineKey: 'line-2', remove: true }] },
    });
    expect(changed.versionId).not.toBe(versionId);
    expect(changed.totalPence).toBeLessThan(before.totalPence);
    expect(changed.totalPence).toBeLessThan(50_000);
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
      // A lower money line, so this one price is over it as well.
      await inBusiness((scope) => setQuotingSetting(scope, 'quoting.review_line_pence', 20_000, TEST));
      try {
        const preview = await priceManualQuote(t.db, business, { jobId, byPartyId: ben(), request });
        expect(preview.totalPence).toBeGreaterThanOrEqual(20_000);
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
        expect(badges.get(jobId)).toEqual(['big', 'complex']);
      } finally {
        await inBusiness((scope) => setQuotingSetting(scope, 'quoting.review_line_pence', 50_000, TEST));
      }
    },
  );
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

  // Either-or quote lines: the badge counts the dearer option while the customer may still keep it.
  it('names a job big for an either-or option, sold before the money line came down', async () => {
    const jobId = await newJob();
    await inBusiness((scope) => setQuotingSetting(scope, 'quoting.review_line_pence', 100_000, TEST));
    try {
      const { versionId } = await draft(jobId, [
        line(1, 90),
        line(2, 440, { description: 'Replace internal door 1', insteadOf: 'line-1' }),
      ]);
      expect(await versionOf(versionId)).toMatchObject({ status: 'approved' });
    } finally {
      await inBusiness((scope) => setQuotingSetting(scope, 'quoting.review_line_pence', 50_000, TEST));
    }
    expect(await badgeOf(jobId, business.parties.customer)).toEqual(['big']);
  });

  it('names a big job and a complex one, held and after they pass', async () => {
    const jobId = await newJob();
    const { versionId } = await draft(jobId, BIG, { surveyNeeded: true });
    expect(await badgeOf(jobId, business.parties.customer)).toEqual(['big', 'complex']);
    await releaseHeldPrice(t.db, business, { versionId, byPartyId: ben() });
    expect(await badgeOf(jobId, business.parties.customer)).toEqual(['big', 'complex']);
  });
});
