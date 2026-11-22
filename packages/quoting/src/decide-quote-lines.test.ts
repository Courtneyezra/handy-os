/**
 * The customer's answer to each line of the quote that stands (WP7, PRD requirement 20), through
 * the one price writer: the lines kept accepted and the rest declined, each with its event, answered
 * once, and his pay only for the lines kept. And what the lines kept cost at a date tier
 * (requirement 21). An embedded Postgres.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { partyActor, systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { and, eq } from 'drizzle-orm';
import { flexOptionsFor, flexOptionsOf, keptTierPrice } from './flex-options';
import {
  approveOrEditQuote,
  decideQuoteLines,
  draftAgentQuote,
  keptLinesPriced,
  QuoteLinesFixedError,
  StaleQuoteVersionError,
} from './price-writer';
import { payOf } from './pay';
import { loadQuoteVersion } from './quotes';
import { DEFAULT_FLEX_CONFIG } from './quote-agent-settings';

const TEST = systemActor('test');
let t: TestDatabase;
let business: SeededBusiness;
beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
});
afterAll(() => t.close());

/** A job his, with the quote agent's draft of three lines: a tap, shelves and a door. */
async function drafted(
  minutes: { tap?: number; shelves?: number; door?: number } = {},
  only?: readonly string[],
): Promise<{ jobId: string; versionId: string }> {
  const jobId = await withBusiness(t.db, business, async (scope) => {
    const objectiveId = randomUUID();
    await scope.tx.insert(schema.objectives).values({
      id: objectiveId,
      businessId: scope.businessId,
      title: 'Three small jobs',
      requestedByPartyId: business.parties.customer,
    });
    await appendEvent(scope, {
      type: 'objective.created',
      actor: TEST,
      subjectId: objectiveId,
      payload: {},
      idempotencyKey: `test:objective:${objectiveId}`,
    });
    const id = randomUUID();
    await scope.tx.insert(schema.jobs).values({
      id,
      businessId: scope.businessId,
      objectiveId,
      customerPartyId: business.parties.customer,
      stage: 'scoping',
    });
    await appendEvent(scope, {
      type: 'job.created',
      actor: TEST,
      subjectId: id,
      payload: { objectiveId, stage: 'scoping' },
      idempotencyKey: `test:job:${id}`,
      jobId: id,
    });
    const assignmentId = randomUUID();
    await scope.tx.insert(schema.assignments).values({
      id: assignmentId,
      businessId: scope.businessId,
      jobId: id,
      contractorPartyId: business.parties.contractor,
      role: 'lead',
    });
    await appendEvent(scope, {
      type: 'assignment.made',
      actor: TEST,
      subjectId: assignmentId,
      payload: { jobId: id, contractorPartyId: business.parties.contractor, role: 'lead' },
      idempotencyKey: `test:assignment:${assignmentId}`,
      jobId: id,
    });
    return id;
  });
  const line = (
    lineKey: string,
    description: string,
    category: 'plumbing_minor' | 'shelving' | 'door_fitting',
    minutes: number,
  ) => ({
    lineKey,
    description,
    category,
    minutes,
    materials: [],
    confidence: 0.8,
    assumptions: [],
  });
  const draft = await draftAgentQuote(t.db, business, {
    jobId,
    pricedForPartyId: business.parties.contractor,
    lines: [
      line('tap', 'Fix the tap', 'plumbing_minor', minutes.tap ?? 60),
      line('shelves', 'Put up shelves', 'shelving', minutes.shelves ?? 90),
      line('door', 'Ease the door', 'door_fitting', minutes.door ?? 45),
    ].filter((l) => !only || only.includes(l.lineKey)),
    openQuestions: [],
    explanation: 'Three small jobs in one visit.',
    flexDays: {},
    attemptKey: `test:${jobId}`,
  });
  return { jobId, versionId: draft.versionId };
}

const linesOf = (versionId: string) =>
  withBusiness(t.db, business, async (scope) =>
    (await loadQuoteVersion(scope, versionId))!.lines.map((line) => [line.lineKey, line.status]),
  );
const lineEvents = (jobId: string) =>
  withBusiness(t.db, business, (scope) =>
    scope.tx
      .select({ actor: schema.events.actor, payload: schema.events.payload })
      .from(schema.events)
      .where(
        and(
          eq(schema.events.businessId, scope.businessId),
          eq(schema.events.jobId, jobId),
          eq(schema.events.type, 'quote.line_status_set'),
        ),
      ),
  );
const decide = (versionId: string, declined: string[]) =>
  withBusiness(t.db, business, (scope) =>
    decideQuoteLines(scope, { versionId, declined, by: partyActor(business.parties.customer) }),
  );

describe('the lines kept, priced as if they were the whole quote', () => {
  const approve = async (versionId: string) =>
    (await approveOrEditQuote(t.db, business, { versionId, byPartyId: business.parties.contractor }))
      .versionId;
  const load = (versionId: string) =>
    withBusiness(t.db, business, async (scope) => (await loadQuoteVersion(scope, versionId))!);
  const sum = (lines: readonly { linePence: number }[]) => lines.reduce((total, l) => total + l.linePence, 0);
  /** The time block's percentage on a version's own record. */
  const timeBlock = (pricing: unknown) =>
    (pricing as { factors?: { name: string; inputs: { percent?: number } }[] }).factors?.find(
      (f) => f.name === 'time_block',
    )?.inputs.percent ?? 0;

  /** Crosses `declined` out of a quote of these minutes; compares with a quote of only the jobs kept. */
  async function cross(minutes: { tap: number; shelves: number; door: number }, declined: string[]) {
    const versionId = await approve((await drafted(minutes)).versionId);
    const before = await load(versionId);
    const keys = ['tap', 'shelves', 'door'].filter((key) => !declined.includes(key));
    const charged = withBusiness(t.db, business, async (scope) =>
      keptLinesPriced((await loadQuoteVersion(scope, versionId))!, keys),
    );
    const pricedNow = await charged;
    await decide(versionId, declined);
    const after = await load(versionId);
    const kept = after.lines.filter((line) => line.status === 'accepted');
    const alone = await load(await approve((await drafted(minutes, keys)).versionId));
    return { before, after, kept, pricedNow, alone };
  }

  it('drops the 5% when the jobs kept fall under four hours on site', async () => {
    const { before, kept, pricedNow, alone } = await cross({ tap: 150, shelves: 100, door: 60 }, ['shelves']);
    expect(timeBlock(before.pricing)).toBe(5);
    expect(timeBlock(alone.pricing)).toBe(0);
    // What the charge reads and what is written are one price: the kept jobs' own quote's.
    expect(sum(kept)).toBe(sum(alone.lines));
    expect(sum(pricedNow)).toBe(sum(alone.lines));
    const keptBefore = before.lines.filter((line) => line.lineKey !== 'shelves');
    expect(sum(kept)).toBeGreaterThan(sum(keptBefore));
    // Labour and materials are each line's own: only the adjustment moves.
    for (const line of kept) {
      const was = before.lines.find((l) => l.lineKey === line.lineKey)!;
      expect([line.labourPence, line.materialsPence]).toEqual([was.labourPence, was.materialsPence]);
    }
  });

  it('keeps the 5% when the jobs kept are still over four hours', async () => {
    const { before, kept, alone } = await cross({ tap: 150, shelves: 100, door: 60 }, ['door']);
    expect(timeBlock(before.pricing)).toBe(5);
    expect(timeBlock(alone.pricing)).toBe(5);
    expect(sum(kept)).toBe(sum(alone.lines));
  });

  it('takes 10% to 5% when the jobs kept fall from over eight hours to between four and eight', async () => {
    const { before, kept, alone } = await cross({ tap: 300, shelves: 180, door: 60 }, ['shelves']);
    expect(timeBlock(before.pricing)).toBe(10);
    expect(timeBlock(alone.pricing)).toBe(5);
    expect(sum(kept)).toBe(sum(alone.lines));
  });

  it('prices a quote with nothing crossed exactly as it was stored', async () => {
    const versionId = await approve((await drafted({ tap: 150, shelves: 100, door: 60 })).versionId);
    const before = await load(versionId);
    expect(keptLinesPriced(before, ['tap', 'shelves', 'door'])).toEqual(before.lines);
    await decide(versionId, []);
    const after = await load(versionId);
    expect(after.lines.map((l) => [l.lineKey, l.linePence])).toEqual(
      before.lines.map((l) => [l.lineKey, l.linePence]),
    );
  });

  it('pays the handyman on the labour kept, whatever the time block does', async () => {
    const { before, after } = await cross({ tap: 150, shelves: 100, door: 60 }, ['shelves']);
    expect(payOf(after, 70)).toBe(
      payOf({ ...before, lines: before.lines.filter((line) => line.lineKey !== 'shelves') }, 70),
    );
  });
});

describe('the customer’s answer to each line', () => {
  it('accepts the lines kept and declines the rest, each with its event, once', async () => {
    const { jobId, versionId } = await drafted();
    const approved = await approveOrEditQuote(t.db, business, {
      versionId,
      byPartyId: business.parties.contractor,
    });
    const load = () => withBusiness(t.db, business, (scope) => loadQuoteVersion(scope, approved.versionId));
    const before = (await load())!;
    await decide(approved.versionId, ['door']);
    // His pay is for the lines kept: the declined door is not in it.
    const after = (await load())!;
    expect(payOf(after, 70)).toBeLessThan(payOf(before, 70));
    expect(payOf(after, 70)).toBe(
      payOf({ ...before, lines: before.lines.filter((line) => line.lineKey !== 'door') }, 70),
    );
    expect(await linesOf(approved.versionId)).toEqual([
      ['tap', 'accepted'],
      ['shelves', 'accepted'],
      ['door', 'declined'],
    ]);
    const answers = (await lineEvents(jobId)).filter(
      (event) => event.actor === partyActor(business.parties.customer),
    );
    expect(answers.map((event) => event.payload)).toEqual(
      expect.arrayContaining([
        { quoteVersionId: approved.versionId, from: 'approved_by_handyman', to: 'accepted' },
        { quoteVersionId: approved.versionId, from: 'approved_by_handyman', to: 'declined' },
      ]),
    );
    expect(answers).toHaveLength(3);

    // The same answers again write nothing; different ones are refused.
    await decide(approved.versionId, ['door']);
    expect(
      (await lineEvents(jobId)).filter((event) => event.actor === partyActor(business.parties.customer)),
    ).toHaveLength(3);
    await expect(decide(approved.versionId, [])).rejects.toBeInstanceOf(QuoteLinesFixedError);
  });

  it.each([false, true])('answers only a new line once (declined: %s)', async (declineNew) => {
    const { jobId, versionId } = await drafted();
    const approved = await approveOrEditQuote(t.db, business, {
      versionId,
      byPartyId: business.parties.contractor,
    });
    await decide(approved.versionId, ['door']);
    const revised = await approveOrEditQuote(t.db, business, {
      versionId: approved.versionId,
      byPartyId: business.parties.operator,
      edit: {
        lines: [{ lineKey: 'patch', add: { title: 'Paint a patch', category: 'painting', minutes: 20 } }],
      },
    });
    expect(await linesOf(revised.versionId)).toEqual([
      ['tap', 'accepted'],
      ['shelves', 'accepted'],
      ['door', 'declined'],
      ['patch', 'approved_by_handyman'],
    ]);
    const before = await lineEvents(jobId);
    await expect(decide(revised.versionId, ['tap', 'door'])).rejects.toBeInstanceOf(QuoteLinesFixedError);
    expect(await lineEvents(jobId)).toEqual(before);
    const declines = declineNew ? ['door', 'patch'] : ['door'];
    await decide(revised.versionId, declines);
    expect(await linesOf(revised.versionId)).toEqual([
      ['tap', 'accepted'],
      ['shelves', 'accepted'],
      ['door', 'declined'],
      ['patch', declineNew ? 'declined' : 'accepted'],
    ]);
    expect(await lineEvents(jobId)).toHaveLength(before.length + 1);
    await decide(revised.versionId, declines);
    expect(await lineEvents(jobId)).toHaveLength(before.length + 1);
    await expect(decide(revised.versionId, declineNew ? ['door'] : ['door', 'patch'])).rejects.toBeInstanceOf(
      QuoteLinesFixedError,
    );
  });

  it('refuses a draft, a line the quote does not have, and answers that keep nothing', async () => {
    const { versionId } = await drafted();
    await expect(decide(versionId, [])).rejects.toBeInstanceOf(StaleQuoteVersionError);
    const approved = await approveOrEditQuote(t.db, business, {
      versionId,
      byPartyId: business.parties.contractor,
    });
    await expect(decide(approved.versionId, ['garden'])).rejects.toBeInstanceOf(QuoteLinesFixedError);
    await expect(decide(approved.versionId, ['tap', 'shelves', 'door'])).rejects.toBeInstanceOf(
      QuoteLinesFixedError,
    );
    expect((await linesOf(approved.versionId)).map(([, status]) => status)).toEqual([
      'approved_by_handyman',
      'approved_by_handyman',
      'approved_by_handyman',
    ]);
  });
});

describe('what the lines kept cost at a tier', () => {
  it('is the stored price with every line kept, else the tier’s discount off the lines kept, to the pound', async () => {
    const { versionId } = await drafted();
    const version = await withBusiness(t.db, business, (scope) => loadQuoteVersion(scope, versionId));
    const options = flexOptionsOf(version!.flexOptions)!;
    expect(options.tiers.map((option) => option.tier)).toEqual(['priority', 'pick_a_day', 'flex', 'relax']);
    const flex = options.tiers.find((option) => option.tier === 'flex')!;
    expect(flex.discountBasis).toBe('labour');
    expect(keptTierPrice(options, flex, options.baseTotalPence, 0, true)).toEqual({
      totalPence: flex.totalPence,
      discountPence: flex.discountPence,
      premiumPence: 0,
    });
    // £123.45 kept, £100 of it labour, Flex's published 10% off the labour: £113.45, to the pound £113.
    expect(keptTierPrice(options, flex, 12_345, 10_000, true)).toEqual({
      totalPence: 11_300,
      discountPence: 1_045,
      premiumPence: 0,
    });
    // Nothing off materials: kept lines that are all materials keep their price.
    expect(keptTierPrice(options, flex, 12_345, 0, true)).toEqual({
      totalPence: 12_345,
      discountPence: 0,
      premiumPence: 0,
    });
    const pickADay = options.tiers.find((option) => option.tier === 'pick_a_day')!;
    expect(keptTierPrice(options, pickADay, 12_345, 10_000, true)).toEqual({
      totalPence: 12_345,
      discountPence: 0,
      premiumPence: 0,
    });
    // Priority: 20% of the labour kept, at least £20 and at most £60, whoever the customer is.
    const priority = options.tiers.find((option) => option.tier === 'priority')!;
    expect(priority).toMatchObject({
      premium: { labourBps: 2_000, minPence: 2_000, maxPence: 6_000 },
      premiumLabel: '+20% on labour',
      discountPence: 0,
    });
    expect(priority.totalPence).toBe(options.baseTotalPence + priority.premiumPence);
    expect(keptTierPrice(options, priority, 20_000, 15_000, true)).toEqual({
      totalPence: 23_000,
      discountPence: 0,
      premiumPence: 3_000,
    });
    expect(keptTierPrice(options, priority, 12_345, 0, true)).toMatchObject({ premiumPence: 2_000 });
    expect(keptTierPrice(options, priority, 90_000, 80_000, true)).toMatchObject({ premiumPence: 6_000 });
  });

  it('uses legacy rounding for partial acceptance and recomputed successor options', () => {
    const options = flexOptionsFor(
      DEFAULT_FLEX_CONFIG,
      {
        finalPricePence: 20_110,
        totalMaterialsWithMarginPence: 10_000,
      },
      50,
      {},
      'total',
    );
    const flex = options.tiers.find((option) => option.tier === 'flex')!;
    const legacy: Partial<typeof flex> = { ...flex };
    delete legacy.discountBasis;
    delete legacy.discountLabel;
    const stored = flexOptionsOf({ ...options, tiers: [legacy] })!;
    expect(keptTierPrice(stored, stored.tiers[0]!, 10_055, 55, true)).toEqual({
      totalPence: 9_100,
      discountPence: 955,
      premiumPence: 0,
    });
    expect(keptTierPrice(stored, stored.tiers[0]!, 10_055, 55, false)).toEqual({
      totalPence: 9_050,
      discountPence: 1_005,
      premiumPence: 0,
    });
    const successor = flexOptionsFor(
      DEFAULT_FLEX_CONFIG,
      {
        finalPricePence: 10_055,
        totalMaterialsWithMarginPence: 10_000,
      },
      50,
      {},
      'total',
    );
    expect(successor.tiers.find((option) => option.tier === 'flex')).toMatchObject({
      discountBasis: 'total',
      totalPence: 9_100,
      discountPence: 955,
    });
  });

  it('reads no tiers from a version that offers none, or from what is not their shape', () => {
    expect(flexOptionsOf(null)).toBeNull();
    expect(flexOptionsOf({ tiers: 'flex' })).toBeNull();
    expect(flexOptionsOf({ baseTotalPence: 100, tiers: [{ tier: 'tomorrow' }] })).toEqual({
      baseTotalPence: 100,
      tiers: [],
    });
  });
});
