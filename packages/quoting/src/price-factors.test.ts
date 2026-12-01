/**
 * The price factors through the one price writer: a quote agent draft is priced at Handy's price
 * card with the business's rules (the launch set unless it changes them), the version keeps every
 * rule as an entry and the basis that prices it again, a handyman's edit is priced on the same basis,
 * the handyman's own card is his pay and never the price, and the settings take only the closed
 * lists. The draft's steps and headline are kept too. An embedded Postgres; no model.
 */
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { systemActor, type JobStage } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { replayPriceFactors, type PriceFactorBasis } from '@handy-os/domain';
import type { FlexOptions } from './flex-options';
import { payOf } from './pay';
import {
  approveOrEditQuote,
  decideQuoteLines,
  draftAgentQuote,
  reissueQuote,
  retainQuoteFlexDays,
  setQuoteFlexDays,
  type AgentDraftInput,
} from './price-writer';
import { recordQuoteOpened } from './quote-links';
import {
  DEFAULT_FLEX_CONFIG,
  loadPriceFactors,
  QuotingSettingError,
  setQuotingSetting,
} from './quote-agent-settings';
import { loadQuoteVersion } from './quotes';
import type { RecordedPriceFactor } from './rate-card-pricing';
import { setHandymanRateCard } from './rate-cards';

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
  options: { postcode?: string; stage?: JobStage } = {},
): Promise<string> {
  return withBusiness(t.db, business, async (scope) => {
    let propertyId: string | null = null;
    if (options.postcode) {
      propertyId = randomUUID();
      await scope.tx.insert(schema.properties).values({
        id: propertyId,
        businessId: scope.businessId,
        address: {},
        postcode: options.postcode,
        dedupeKey: `test:${propertyId}`,
      });
      await appendEvent(scope, {
        type: 'property.created',
        actor: TEST,
        subjectId: propertyId,
        payload: {},
        idempotencyKey: `test:property:${propertyId}`,
      });
    }
    const objectiveId = randomUUID();
    await scope.tx.insert(schema.objectives).values({
      id: objectiveId,
      businessId: scope.businessId,
      title: 'Tap and shelves',
      requestedByPartyId: business.parties.customer,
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
      customerPartyId: business.parties.customer,
      stage: options.stage ?? 'scoping',
      propertyId,
    });
    await appendEvent(scope, {
      type: 'job.created',
      actor: TEST,
      subjectId: jobId,
      payload: { objectiveId, stage: options.stage ?? 'scoping' },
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

function draftInput(
  business: SeededBusiness,
  jobId: string,
  overrides: Partial<AgentDraftInput> = {},
): AgentDraftInput {
  return {
    jobId,
    pricedForPartyId: business.parties.contractor,
    lines: [
      {
        lineKey: 'line-1',
        description: 'Replace the kitchen tap cartridge',
        category: 'plumbing_minor',
        minutes: 90,
        materials: [{ ref: 'sku:MAT-TAP-CART-35', quantity: 1 }],
        confidence: 0.85,
        assumptions: ['The isolation valve works'],
        scopeSteps: ['Turn off the water', 'Swap the cartridge', 'Test for leaks and clean up'],
      },
      {
        lineKey: 'line-2',
        description: 'Put up one shelf',
        category: 'shelving',
        minutes: 30,
        materials: [],
        confidence: 0.9,
        assumptions: [],
      },
    ],
    openQuestions: [],
    explanation: 'We will replace the worn cartridge and put up your shelf.',
    headline: {
      contextualHeadline: 'Tap fixed, shelf up',
      jobTopLine: 'Tap cartridge replaced and a shelf put up',
    },
    flexDays: {},
    attemptKey: `test:${jobId}:1`,
    ...overrides,
  };
}

const version = (business: SeededBusiness, id: string) =>
  withBusiness(t.db, business, (scope) => loadQuoteVersion(scope, id)).then((v) => v!);
const recordOf = (v: { pricing: unknown }) =>
  v.pricing as {
    factors: Array<
      RecordedPriceFactor | { name: 'date_tier' | 'priority_tier' | 'date_route'; options: unknown[] }
    >;
    factorBasis: PriceFactorBasis;
  };
/** The rules that made the price: the customer's choices of tier move nothing until made. */
const priced = (v: { pricing: unknown }) =>
  recordOf(v).factors.filter(
    (f): f is RecordedPriceFactor =>
      f.name !== 'date_tier' && f.name !== 'priority_tier' && f.name !== 'date_route',
  );

describe('the price factors on a quote agent draft', () => {
  it('price at Handy’s card with the launch set, record every rule, and pay him at his own card', async () => {
    const business = seeded.second;
    // His own card is higher than Handy's: it moves his pay, never the customer's price.
    await withBusiness(t.db, business, (scope) =>
      setHandymanRateCard(scope, {
        partyId: business.parties.contractor,
        hourlyPence: 3000,
        minimumChargePence: 0,
        materialsMarkupBps: 0,
        by: TEST,
      }),
    );
    const jobId = await newJob(business);
    const drafted = await draftAgentQuote(t.db, business, draftInput(business, jobId));
    const v = await version(business, drafted.versionId);
    // 1.5 hours at plumbing's £77 and a £8.99 cartridge at the card's 27%; the shelf's half hour at
    // shelving's £62 raised to its £95 minimum: £115.50 + £11.42 + £95, to the pound.
    expect(v.totalPence).toBe(22200);
    const entries = priced(v);
    expect(entries.map((e) => [e.name, e.stage, e.appliesTo])).toEqual([
      ['rate_card_labour', 'base', 'labour'],
      ['category_floor', 'base', 'labour'],
      ['materials_markup', 'line', 'materials'],
      ['time_block', 'bundle', 'labour'],
      ['minimum_charge', 'base', 'total'],
      ['whole_pounds', 'rounding', 'total'],
    ]);
    expect(entries.reduce((sum, e) => sum + e.effectPence, 0)).toBe(v.totalPence);
    expect(entries[0]!.settingsVersion).toMatch(/^card:v4:[0-9a-f]{12}$/);
    // £221.92 comes to £222: the 8p goes on the heavier line.
    expect(entries[5]).toMatchObject({ effectPence: 8, perLinePence: [8, 0] });
    expect(entries[1]).toMatchObject({
      perLinePence: [0, 6400],
      settingsVersion: expect.stringMatching(/^category_floor:/),
    });
    // The date tiers are on the record too: the customer's choice, on labour only.
    const tier = recordOf(v).factors.find((f) => f.name === 'date_tier')!;
    expect(tier).toMatchObject({ stage: 'customer_choice', appliesTo: 'labour', effectPence: 0 });
    const flex = (v.flexOptions as FlexOptions).tiers.find((o) => o.tier === 'flex')!;
    // His diary is empty, and the tier-capacity hook is off by default: Flex is its published 10%.
    expect(flex.discountLabel).toBe('\u221210% on labour');
    // £210.50 of labour, 10% off it: £21.05; materials as quoted.
    expect(flex.totalPence).toBe(Math.round((v.totalPence - 2105) / 100) * 100);
    // Pick a Day's route bands are their own entry: published, moving nothing until a day is picked.
    expect(recordOf(v).factors.find((f) => f.name === 'date_route')).toMatchObject({
      version: 1,
      stage: 'customer_choice',
      appliesTo: 'labour',
      effectPence: 0,
      inputs: {
        nearbyMaxAddedMinutes: 10,
        nearbyPence: 0,
        workedPence: 1000,
        newDayPence: 2000,
        farRoundTripMinutes: 40,
        farNewDayPence: 3000,
      },
    });
    // Priority is its own entry: the published premium, 20% of the labour, at least £20, at most £60.
    expect(recordOf(v).factors.find((f) => f.name === 'priority_tier')).toMatchObject({
      version: 1,
      stage: 'customer_choice',
      appliesTo: 'labour',
      effectPence: 0,
      inputs: { labourBps: 2000, minPence: 2000, maxPence: 6000 },
      // £210.50 of labour: 20% is £42.10, to the pound £42 (the config rounds), inside the bounds.
      options: [{ tier: 'priority', effectPence: 4200, label: '+20% on labour' }],
      settingsVersion: expect.stringMatching(/^date_tier:/),
    });
    expect((v.flexOptions as FlexOptions).tiers.find((o) => o.tier === 'priority')!.totalPence).toBe(
      v.totalPence + 4200,
    );
    // The basis prices it again, entry for entry.
    const basis = recordOf(v).factorBasis;
    expect(replayPriceFactors(JSON.parse(JSON.stringify(basis)), entries).totalPence).toBe(v.totalPence);
    // His pay is his card: two hours at £30.
    expect((v.pricing as { payRateCard: { hourlyPence: number } }).payRateCard.hourlyPence).toBe(3000);
    expect(payOf(v, 50)).toBe(6000);
  });

  it('price with the business’s card and rules, keep the basis, and price his edit on it', async () => {
    const business = seeded.first;
    await withBusiness(t.db, business, async (scope) => {
      await setQuotingSetting(
        scope,
        'quoting.price_card',
        {
          version: 4,
          hourlyPence: 4500,
          minimumChargePence: 6000,
          categoryHourlyPence: { plumbing_minor: 5000 },
          categoryMinimumPence: {},
          areas: { enabled: true, rules: [{ area: 'outer', postcodePrefixes: ['NG16'], hourlyPercent: 10 }] },
        },
        TEST,
      );
      await setQuotingSetting(
        scope,
        'quoting.price_factors',
        { returning_cap: { enabled: true }, whole_pounds: { enabled: true } },
        TEST,
      );
    });
    // The customer's earlier job, booked at a standing quote.
    const earlier = await newJob(business, { stage: 'accepted' });
    const first = await draftAgentQuote(
      t.db,
      business,
      draftInput(business, earlier, {
        lines: [{ ...draftInput(business, earlier).lines[1]! }],
        attemptKey: `test:${earlier}:1`,
      }),
    );
    await approveOrEditQuote(t.db, business, {
      versionId: first.versionId,
      byPartyId: business.parties.contractor,
    });
    const before = await version(business, first.versionId);

    const jobId = await newJob(business, { postcode: 'NG16 9ZZ' });
    const drafted = await draftAgentQuote(t.db, business, draftInput(business, jobId));
    const v = await version(business, drafted.versionId);
    const entries = priced(v);
    expect(entries.map((e) => e.name)).toEqual([
      'rate_card_labour',
      'area_rate',
      'category_floor',
      'materials_markup',
      'time_block',
      'minimum_charge',
      'returning_cap',
      'whole_pounds',
    ]);
    // Plumbing at the card's £50, shelving at its £45; the area adds 10% to both.
    expect(entries[0]).toMatchObject({ inputs: { cardVersion: 4, hourlyPence: [5000, 4500] } });
    expect(entries[1]).toMatchObject({ inputs: { area: 'outer', hourlyPercent: 10 } });
    expect(recordOf(v).factorBasis.inputs).toMatchObject({
      area: 'outer',
      returning: { previousJobCount: 1 },
    });
    // Only the area's name is kept: never the postcode.
    expect(JSON.stringify(v.pricing)).not.toMatch(/NG16 ?9ZZ/);
    expect(entries.find((e) => e.name === 'returning_cap')!.inputs).toMatchObject({
      returning: { previousAvgPricePence: before.totalPence },
    });
    expect(v.totalPence % 100).toBe(0);
    expect(entries.reduce((sum, e) => sum + e.effectPence, 0)).toBe(v.totalPence);
    expect(v.lines.reduce((sum, l) => sum + l.linePence, 0)).toBe(v.totalPence);
    expect(replayPriceFactors(recordOf(v).factorBasis, entries).totalPence).toBe(v.totalPence);

    // His edit moves the time; the price is the same basis over the new time.
    const edited = await approveOrEditQuote(t.db, business, {
      versionId: drafted.versionId,
      byPartyId: business.parties.contractor,
      edit: { lines: [{ lineKey: 'line-1', minutes: 105 }] },
    });
    const after = await version(business, edited.versionId);
    const basis = recordOf(after).factorBasis;
    expect(basis.card).toEqual(recordOf(v).factorBasis.card);
    expect(basis.config).toEqual(recordOf(v).factorBasis.config);
    expect(basis.inputs).toEqual(recordOf(v).factorBasis.inputs);
    expect(basis.lines.find((l) => l.key === 'line-1')!.minutes).toBe(105);
    expect(after.totalPence).toBe(replayPriceFactors(basis).totalPence);
    expect(after.lines[0]!.labourPence).toBeGreaterThan(v.lines[0]!.labourPence);
  });

  it('keep the draft’s steps on its lines and its headline for the quote page, through his edit', async () => {
    const business = seeded.second;
    const jobId = await newJob(business);
    const drafted = await draftAgentQuote(t.db, business, draftInput(business, jobId));
    const v = await version(business, drafted.versionId);
    expect(v.lines.map((l) => l.scopeSteps)).toEqual([
      ['Turn off the water', 'Swap the cartridge', 'Test for leaks and clean up'],
      [],
    ]);
    expect(v.messaging).toMatchObject({
      contextualHeadline: 'Tap fixed, shelf up',
      jobTopLine: 'Tap cartridge replaced and a shelf put up',
      layoutTier: 'standard',
    });
    const edited = await approveOrEditQuote(t.db, business, {
      versionId: drafted.versionId,
      byPartyId: business.parties.contractor,
      edit: { lines: [{ lineKey: 'line-2', minutes: 45 }] },
    });
    const after = await version(business, edited.versionId);
    expect(after.lines[0]!.scopeSteps).toEqual(v.lines[0]!.scopeSteps);
    expect(after.messaging).toMatchObject({ contextualHeadline: 'Tap fixed, shelf up' });
  });

  it('take only the closed list of rules, a partial row laid over the launch set, and a whole price card', async () => {
    const business = seeded.second;
    await withBusiness(t.db, business, async (scope) => {
      for (const bad of [
        { customer_segment: { enabled: true } },
        { customer_age: { enabled: true } },
        { urgency_premium: { enabled: true } },
        { demand: { enabled: true } },
        { batch_discount: { enabled: true } },
        { job_context: { enabled: true, rules: [{ percent: 10, propertyTypes: ['flat'] }] } },
        { tier_capacity: { bounds: [{ tier: 'pick_a_day', minDiscountBps: 0, maxDiscountBps: 500 }] } },
        { tier_capacity: { lowUtilisationBps: 9000, highUtilisationBps: 6000 } },
      ]) {
        await expect(
          setQuotingSetting(scope, 'quoting.price_factors', bad as never, TEST),
        ).rejects.toBeInstanceOf(QuotingSettingError);
      }
      await setQuotingSetting(scope, 'quoting.price_factors', { minimum_margin: { enabled: true } }, TEST);
      const config = await loadPriceFactors(scope);
      expect(config.minimum_margin).toEqual({ enabled: true, version: 1, pencePerHour: 6000 });
      // The launch set stands where the row says nothing: the tier-capacity hook and the account hook off.
      expect(config.category_floor.enabled).toBe(true);
      expect(config.time_block.enabled).toBe(true);
      expect(config.whole_pounds.enabled).toBe(true);
      expect(config.tier_capacity.enabled).toBe(false);
      expect(config.job_context.enabled).toBe(false);
      for (const card of [
        {
          version: 0,
          hourlyPence: 4500,
          minimumChargePence: 0,
          categoryHourlyPence: {},
          categoryMinimumPence: {},
          areas: { enabled: false, rules: [] },
        },
        {
          version: 1,
          hourlyPence: 4500,
          minimumChargePence: 0,
          categoryHourlyPence: { boilers: 9000 },
          categoryMinimumPence: {},
          areas: { enabled: false, rules: [] },
        },
        // The materials markup is the business's one markup, not the card's.
        {
          version: 1,
          hourlyPence: 4500,
          minimumChargePence: 0,
          materialsMarkupBps: 1500,
          categoryHourlyPence: {},
          categoryMinimumPence: {},
          areas: { enabled: false, rules: [] },
        },
      ])
        await expect(
          setQuotingSetting(scope, 'quoting.price_card', card as never, TEST),
        ).rejects.toBeInstanceOf(QuotingSettingError);
    });
  });

  it('replays preserved work, reissue uplifts and refreshed date tiers from their persisted records', async () => {
    const business = seeded.second;
    const assertReplay = (v: Awaited<ReturnType<typeof version>>) => {
      const entries = priced(v);
      for (const factor of recordOf(v).factors)
        expect((factor as RecordedPriceFactor).perLinePence).toHaveLength(v.lines.length);
      const replayed = replayPriceFactors(recordOf(v).factorBasis, entries);
      expect(replayed.totalPence).toBe(v.totalPence);
      expect(replayed.lines.map((line) => line.key)).toEqual(v.lines.map((line) => line.lineKey));
      for (const [index, line] of v.lines.entries()) {
        const expected = line.status === 'declined' ? 0 : line.linePence;
        expect(replayed.lines[index]!.totalPence).toBe(expected);
        expect(entries.reduce((sum, entry) => sum + entry.perLinePence[index]!, 0)).toBe(expected);
        for (const [entryIndex, entry] of entries.entries())
          expect(entry.perLinePence[index]).toBe(replayed.entries[entryIndex]!.perLinePence[index]);
      }
      expect(entries.reduce((sum, entry) => sum + entry.effectPence, 0)).toBe(v.totalPence);
      expect(recordOf(v).factors.find((entry) => entry.name === 'date_tier')).toMatchObject({
        options: (v.flexOptions as FlexOptions).tiers
          .filter((option) => !option.premium)
          .map((option) => ({
            tier: option.tier,
            effectPence: option.discountPence === 0 ? 0 : -option.discountPence,
            label: option.discountLabel,
          })),
      });
    };
    const jobId = await newJob(business);
    const drafted = await draftAgentQuote(t.db, business, draftInput(business, jobId));
    assertReplay(await version(business, drafted.versionId));
    await approveOrEditQuote(t.db, business, {
      versionId: drafted.versionId,
      byPartyId: business.parties.contractor,
    });
    await withBusiness(t.db, business, (scope) =>
      decideQuoteLines(scope, { versionId: drafted.versionId, declined: ['line-2'], by: TEST }),
    );
    const base = await version(business, drafted.versionId);
    const extra = await approveOrEditQuote(t.db, business, {
      versionId: base.id,
      byPartyId: business.parties.contractor,
      kind: 'extra_work',
      edit: {
        lines: [
          // Two hours, so the new line costs more than the £95 minimum the declined shelf was charged.
          { lineKey: 'line-3', add: { title: 'Fit two more shelves', category: 'shelving', minutes: 120 } },
        ],
      },
    });
    const extraVersion = await version(business, extra.versionId);
    expect(extra.status).toBe('offered');
    expect(extraVersion.totalPence).toBeGreaterThan(base.totalPence);
    expect(recordOf(extraVersion).factorBasis.adjustments).toEqual(
      base.lines
        .filter((line) => line.status !== 'declined')
        .map((line) => ({
          name: 'carried_forward',
          version: 1,
          priorVersionId: base.id,
          lineKey: line.lineKey,
          amountPence: line.linePence,
        })),
    );
    assertReplay(extraVersion);

    const reissueJobId = await newJob(business);
    const reissueDraft = await draftAgentQuote(t.db, business, draftInput(business, reissueJobId));
    await approveOrEditQuote(t.db, business, {
      versionId: reissueDraft.versionId,
      byPartyId: business.parties.contractor,
    });
    const edited = await approveOrEditQuote(t.db, business, {
      versionId: reissueDraft.versionId,
      byPartyId: business.parties.contractor,
      edit: { lines: [{ lineKey: 'line-1', minutes: 105 }] },
    });
    const approved = await version(business, edited.versionId);
    assertReplay(approved);
    const opened = new Date('2026-11-04T10:00:00Z');
    await withBusiness(t.db, business, (scope) => recordQuoteOpened(scope, approved, opened));
    const reissued = await reissueQuote(
      t.db,
      business,
      { versionId: approved.id, by: TEST },
      new Date(opened.getTime() + 49 * 3600000),
    );
    const uplifted = await version(business, reissued.versionId);
    expect(reissued.kind).toBe('uplift');
    expect(uplifted.totalPence).toBeGreaterThan(approved.totalPence);
    expect(recordOf(uplifted).factorBasis.adjustments).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'reissue_uplift', priorVersionId: approved.id }),
      ]),
    );
    assertReplay(uplifted);

    const refreshInput = {
      versionId: uplifted.id,
      pricedFor: uplifted.pricedFor!,
      minutes: uplifted.lines.reduce((sum, line) => sum + line.minutes + line.allowanceMinutes, 0),
      days: {},
    };
    for (const [refresh, discountBps] of [
      [setQuoteFlexDays, 500],
      [retainQuoteFlexDays, 750],
    ] as const) {
      await withBusiness(t.db, business, (scope) =>
        setQuotingSetting(
          scope,
          'quoting.flex_tiers',
          {
            ...DEFAULT_FLEX_CONFIG,
            tiers: DEFAULT_FLEX_CONFIG.tiers.map((rule) =>
              rule.tier === 'flex' ? { ...rule, discountBps } : rule,
            ),
          },
          TEST,
        ),
      );
      expect(await refresh(t.db, business, refreshInput)).toBe(true);
      const refreshed = await version(business, uplifted.id);
      expect(refreshed.flexOptions).toEqual(uplifted.flexOptions);
      expect(
        (refreshed.flexOptions as FlexOptions).tiers.find((tier) => tier.tier === 'flex')!.discountBps,
      ).toBe((uplifted.flexOptions as FlexOptions).tiers.find((tier) => tier.tier === 'flex')!.discountBps);
      assertReplay(refreshed);
    }
  });
});

describe('confirmed commercial pricing through the one writer', () => {
  it('starts off, accepts only staff-confirmed scoped facts, freezes the explained offer and neutral date comparator', async () => {
    const { DEFAULT_COMMERCIAL_POLICY } = await import('@handy-os/domain');
    const { commercialCohort, commercialProjectionFor, confirmCommercialFact, monitorCommercialPricing } =
      await import('./commercial-policy');
    const { PriceFactorInputsSchema } = await import('./quote-agent-settings');
    const business = seeded.second;
    const jobId = await newJob(business);
    const now = new Date('2026-11-04T09:00:00Z');
    const initial = structuredClone(DEFAULT_COMMERCIAL_POLICY);
    initial.enabled = true;
    initial.startedAt = '2026-11-01T09:00:00Z';
    for (
      let index = 0;
      commercialCohort(business.businessId, business.parties.customer, initial) === 'standard';
      index++
    )
      initial.assignmentSalt = `test-${index}`;
    await withBusiness(t.db, business, async (scope) => {
      await setQuotingSetting(
        scope,
        'quoting.price_factors',
        {
          commercial: initial,
          minimum_margin: { enabled: false },
          returning_cap: { enabled: false },
          whole_pounds: { enabled: false },
        },
        TEST,
      );
      await expect(
        confirmCommercialFact(scope, {
          jobId,
          byPartyId: business.parties.customer,
          fact: 'portfolio',
          attemptKey: 'unauthorised',
        }),
      ).rejects.toThrow('approvals.decide');
      const evidenceId = await confirmCommercialFact(scope, {
        jobId,
        byPartyId: business.parties.operator,
        fact: 'portfolio',
        attemptKey: 'portfolio-1',
      });
      expect(
        await commercialProjectionFor(scope, { id: jobId, customerPartyId: business.parties.customer }),
      ).toEqual({ bundle: null, portfolio: { evidenceId } });
      expect(
        await commercialProjectionFor(scope, { id: jobId, customerPartyId: seeded.first.parties.customer }),
      ).toEqual({ bundle: null, portfolio: null });
      const bundleId = await confirmCommercialFact(scope, {
        jobId,
        byPartyId: business.parties.operator,
        fact: 'bundle',
        lineKeys: ['a', 'b'],
        attemptKey: 'bundle-1',
      });
      const [job] = await scope.tx.select().from(schema.jobs).where(eq(schema.jobs.id, jobId));
      const projected = await commercialProjectionFor(
        scope,
        { id: jobId, customerPartyId: business.parties.customer, scopeVersion: job!.scopeVersion },
        ['a', 'b', 'c'],
      );
      expect(projected.bundle).toEqual({ evidenceId: bundleId, lineKeys: ['a', 'b'], visitCount: 1 });
      const first = await monitorCommercialPricing(scope, jobId, now);
      expect(first.config.commercial?.promotedAt).toBeNull();
      expect(first.comparison.treatment.viewed).toBe(0);
    });
    const input = draftInput(business, jobId);
    const drafted = await draftAgentQuote(t.db, business, input, now);
    const v = await version(business, drafted.versionId);
    const basis = recordOf(v).factorBasis;
    expect(basis.inputs.commercial).toMatchObject({
      profile: 'initial',
      cohort: 'treatment',
      projection: { portfolio: { evidenceId: expect.any(String) } },
    });
    expect(basis.inputs.commercial?.envelopeScaleBps).toBeGreaterThan(0);
    const entry = priced(v).find((f) => f.name === 'commercial_portfolio')!;
    expect(entry.effectPence).toBeLessThan(0);
    expect(entry.label).toMatch(/Confirmed portfolio discount/);
    const replayed = replayPriceFactors(basis);
    expect(replayed.totalPence).toBe(v.totalPence);
    const standard = replayPriceFactors({
      ...basis,
      config: { ...basis.config, commercial: { ...basis.config.commercial!, enabled: false } },
    });
    expect(replayed.totalPence).toBeLessThan(standard.totalPence);
    for (const protectedKey of [
      'OLDER_WOMAN',
      'age',
      'vulnerability',
      'postcodeAffluence',
      'customerSegment',
    ])
      expect(PriceFactorInputsSchema.safeParse({ ...basis.inputs, [protectedKey]: 'injected' }).success).toBe(
        false,
      );
    await approveOrEditQuote(
      t.db,
      business,
      { versionId: v.id, byPartyId: business.parties.contractor },
      now,
    );
    const approved = await version(business, v.id);
    await withBusiness(t.db, business, async (scope) => {
      // A kill switch can be changed without reassigning the experiment or rewriting an issued offer.
      await setQuotingSetting(scope, 'quoting.price_factors', { commercial: { enabled: false } }, TEST);
      const stored = await loadPriceFactors(scope);
      expect(stored.commercial?.startedAt).toBe(initial.startedAt);
      expect(stored.commercial?.enabled).toBe(false);
      await expect(
        setQuotingSetting(
          scope,
          'quoting.price_factors',
          { commercial: { assignmentSalt: 'reshuffle' } },
          TEST,
        ),
      ).rejects.toThrow('keeps its assignment');
    });
    expect((await version(business, approved.id)).totalPence).toBe(approved.totalPence);
    expect(recordOf(await version(business, approved.id)).factorBasis).toEqual(basis);
    await withBusiness(t.db, business, (scope) => recordQuoteOpened(scope, approved, now));
    const renewed = await reissueQuote(
      t.db,
      business,
      { versionId: approved.id, by: TEST },
      new Date(now.getTime() + 49 * 3600000),
    );
    const reissued = await version(business, renewed.versionId);
    expect(renewed.kind).toBe('uplift');
    expect(reissued.totalPence).toBeGreaterThan(approved.totalPence);
    expect(recordOf(reissued).factorBasis.inputs).toEqual(basis.inputs);
    expect(recordOf(reissued).factorBasis.config).toEqual(basis.config);
  });
});

it('keeps the commercial basis through a pre-issue agent redraft after the live policy changes', async () => {
  const business = seeded.second;
  const now = new Date('2026-11-04T10:00:00Z');
  await withBusiness(t.db, business, (scope) =>
    setQuotingSetting(scope, 'quoting.price_factors', { commercial: { enabled: true } }, TEST),
  );
  const jobId = await newJob(business);
  const input = draftInput(business, jobId);
  const first = await draftAgentQuote(t.db, business, input, now);
  const before = await version(business, first.versionId);
  await withBusiness(t.db, business, (scope) =>
    setQuotingSetting(scope, 'quoting.price_factors', { commercial: { enabled: false } }, TEST),
  );
  const next = await draftAgentQuote(
    t.db,
    business,
    { ...input, sourceVersionId: before.id, attemptKey: `test:${jobId}:2` },
    new Date('2026-11-05T10:00:00Z'),
  );
  const after = await version(business, next.versionId);
  expect(after.totalPence).toBe(before.totalPence);
  expect(recordOf(after).factorBasis.inputs).toEqual(recordOf(before).factorBasis.inputs);
  expect(recordOf(after).factorBasis.config).toEqual(recordOf(before).factorBasis.config);
  await approveOrEditQuote(
    t.db,
    business,
    { versionId: after.id, byPartyId: business.parties.contractor },
    new Date('2026-11-05T10:00:00Z'),
  );
  await withBusiness(t.db, business, async (scope) => {
    await recordQuoteOpened(scope, { ...after, status: 'approved' }, new Date('2026-11-05T10:00:00Z'));
    await setQuotingSetting(scope, 'quoting.price_factors', { commercial: { enabled: true } }, TEST);
    const { monitorCommercialPricing } = await import('./commercial-policy');
    const sample = await monitorCommercialPricing(scope, jobId, new Date('2026-11-14T10:00:00Z'));
    // Only the prior verified-portfolio offer is an eligible exposure. An unchanged standard
    // quote cannot supply experiment evidence merely because it was assigned to treatment.
    expect(sample.comparison.treatment.viewed).toBe(1);
  });
});

it.each([false, true])(
  'excludes ineligible busy holdouts from portfolio promotion (zero scale: %s)',
  async (zeroScale) => {
    const { DEFAULT_COMMERCIAL_POLICY } = await import('@handy-os/domain');
    const { monitorCommercialPricing } = await import('./commercial-policy');
    const business = seeded.first;
    const jobId = await newJob(business);
    const policy = {
      ...structuredClone(DEFAULT_COMMERCIAL_POLICY),
      enabled: true,
      startedAt: '2026-10-01T09:00:00Z',
      factors: { ...DEFAULT_COMMERCIAL_POLICY.factors, demand: zeroScale },
      scalesBps: { ...DEFAULT_COMMERCIAL_POLICY.scalesBps, demand: zeroScale ? 0 : 10000 },
    };
    const openedAt = new Date('2026-10-02T09:00:00Z');
    const paidAt = new Date('2026-10-03T09:00:00Z');
    const evidenceId = '00000000-0000-4000-8000-000000000001';
    const rows = Array.from({ length: 200 }, (_, i) => ({
      quoteId: `observation-${i}`,
      openedAt,
      pricing: {
        factorBasis: {
          config: { commercial: policy },
          inputs: {
            commercial: {
              version: 1,
              profile: 'initial',
              cohort: i < 100 ? 'treatment' : 'standard',
              capturedAt: openedAt.toISOString(),
              projection: { bundle: null, portfolio: i < 120 ? { evidenceId } : null },
              comparison: {
                treatment: { viewed: 0, paid: 0 },
                control: { viewed: 0, paid: 0 },
                maturedDays: 0,
              },
              demand:
                i < 120
                  ? null
                  : {
                      utilisationBps: 9000,
                      availableMinutes: 1000,
                      bookedMinutes: 900,
                      offeredDays: 10,
                      quality: 'confirmed',
                      from: '2026-10-03',
                      days: 14,
                      measuredAt: openedAt.toISOString(),
                    },
            },
          },
        },
        factors: i < 100 ? [{ name: 'commercial_portfolio', effectPence: -500 }] : [],
      },
    }));
    const payments = rows
      .filter((_, i) => i < 40 || (i >= 100 && i < 108) || i >= 120)
      .map((row) => ({ quoteId: row.quoteId, paidAt }));
    const query = (values: unknown[]) => {
      const promise = Promise.resolve(values);
      const chain = {
        from: () => chain,
        innerJoin: () => chain,
        where: () => chain,
        orderBy: () => chain,
        then: promise.then.bind(promise),
      };
      return chain;
    };
    const rollback = new Error('rollback monitor fixture');
    await expect(
      withBusiness(t.db, business, async (scope) => {
        await setQuotingSetting(scope, 'quoting.price_factors', { commercial: policy }, TEST);
        const tx = new Proxy(scope.tx, {
          get(target, property) {
            if (property === 'selectDistinct') return () => query([]);
            if (property === 'select')
              return (fields: Record<string, unknown>) => {
                if ('pricing' in fields && 'openedAt' in fields) return query(rows);
                if ('paidAt' in fields) return query(payments);
                return target.select(fields as never);
              };
            const value = Reflect.get(target, property);
            return typeof value === 'function' ? value.bind(target) : value;
          },
        });
        const result = await monitorCommercialPricing(
          { ...scope, tx },
          jobId,
          new Date('2026-11-01T09:00:00Z'),
        );
        expect(result.comparison.treatment).toEqual({ viewed: 100, paid: 40 });
        expect(result.comparison.control).toEqual({ viewed: 20, paid: 8 });
        expect(result.config.commercial?.promotedAt).toBe('2026-11-01T09:00:00.000Z');
        expect((await loadPriceFactors(scope)).commercial?.promotedAt).toBe('2026-11-01T09:00:00.000Z');
        throw rollback;
      }),
    ).rejects.toBe(rollback);
  },
);
