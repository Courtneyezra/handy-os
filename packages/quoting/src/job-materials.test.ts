/**
 * Materials in quotes (the founder's decisions of 23 Nov 2026): Handy AI's allowance for a part the
 * price list does not hold, a material the customer supplies as a flag, the price list searched by
 * words, and a handyman's own materials on his own price with the band on labour only.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { partyActor, systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { lineMaterialsAtMarkup, ownMaterialsDeltaPence, priceBand } from '@handy-os/domain';
import { and, eq } from 'drizzle-orm';
import { searchMaterialsCatalogue } from './agent-reads';
import { jobMaterialsOf, materialsMarkupBpsOf } from './job-materials';
import { guideRangeOf } from './picks';
import {
  draftAgentQuote,
  ownPricePayByPound,
  proposeOwnPrice,
  QuoteEditRejectedError,
  type AgentDraftInput,
} from './price-writer';
import { loadQuoteForJob, loadQuoteVersion } from './quotes';
import { loadPricingSettings } from './settings';

const TEST = systemActor('test');
let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
}, 120_000);
afterAll(() => t.close());

const at =
  (business: SeededBusiness) =>
  <T>(work: Parameters<typeof withBusiness<T>>[2]) =>
    withBusiness(t.db, business, work);

async function newJob(business: SeededBusiness): Promise<string> {
  return withBusiness(t.db, business, async (scope) => {
    const objectiveId = randomUUID();
    await scope.tx.insert(schema.objectives).values({
      id: objectiveId,
      businessId: scope.businessId,
      title: 'Dripping tap and shelves',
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
    return jobId;
  });
}

function draftInput(jobId: string, tap: Partial<AgentDraftInput['lines'][number]> = {}): AgentDraftInput {
  return {
    jobId,
    pricedForPartyId: null,
    lines: [
      {
        lineKey: 'line-1',
        description: 'Replace kitchen tap cartridge',
        category: 'plumbing_minor',
        minutes: 90,
        materials: [{ ref: 'sku:MAT-TAP-CART-35', quantity: 1 }],
        confidence: 0.9,
        assumptions: [],
        ...tap,
      },
      {
        lineKey: 'line-2',
        description: 'Put up three shelves',
        category: 'carpentry',
        minutes: 120,
        materials: [],
        confidence: 0.9,
        assumptions: [],
      },
    ],
    openQuestions: [],
    explanation: 'We will replace the worn cartridge and put up your shelves.',
    flexDays: {},
    attemptKey: `test:${jobId}:${randomUUID()}`,
    scopeConfident: true,
  };
}

const current = async (business: SeededBusiness, jobId: string) =>
  (await at(business)((scope) => loadQuoteForJob(scope, jobId)))!.current!;

describe("Handy AI's allowance and the customer's own materials", () => {
  it('prices an allowance at its estimated cost plus the mark-up and stores it as an estimate', async () => {
    const business = seeded.first;
    const plain = await newJob(business);
    await draftAgentQuote(t.db, business, draftInput(plain));
    const before = await current(business, plain);

    const jobId = await newJob(business);
    await draftAgentQuote(
      t.db,
      business,
      draftInput(jobId, { allowances: [{ name: '15mm isolating valve', quantity: 2, unitCostPence: 450 }] }),
    );
    const version = await current(business, jobId);
    const { settings } = await at(business)(loadPricingSettings);
    const markupBps = materialsMarkupBpsOf(version.pricing, settings.materialsMarginPercent);
    const tap = version.lines.find((line) => line.lineKey === 'line-1')!;
    const was = before.lines.find((line) => line.lineKey === 'line-1')!;
    const allowance = tap.materials.find((m) => m.estimate)!;
    expect(allowance).toMatchObject({
      name: '15mm isolating valve',
      quantity: 2,
      unitCostPence: 450,
      skuId: null,
    });
    // Cost plus the mark-up, never nothing: 2 x £4.50 on top of the cartridge.
    expect(tap.materialsCostPence).toBe(was.materialsCostPence + 900);
    expect(tap.materialsPence).toBe(
      lineMaterialsAtMarkup(
        tap.materials.map((m) => ({ ref: m.name, quantity: m.quantity, unitCostPence: m.unitCostPence })),
        markupBps,
      ),
    );
    expect(tap.materialsPence).toBeGreaterThan(was.materialsPence);

    const [row] = await at(business)((scope) =>
      scope.tx
        .select()
        .from(schema.quoteLineMaterials)
        .where(
          and(
            eq(schema.quoteLineMaterials.businessId, scope.businessId),
            eq(schema.quoteLineMaterials.quoteLineId, tap.id),
            eq(schema.quoteLineMaterials.source, 'allowance'),
          ),
        ),
    );
    expect(row).toMatchObject({ name: '15mm isolating valve', needsCheck: false, customerSupplies: false });
  });

  it('refuses an allowance with no cost: a needed part never prices at nothing in silence', async () => {
    const business = seeded.first;
    const jobId = await newJob(business);
    await expect(
      draftAgentQuote(
        t.db,
        business,
        draftInput(jobId, { allowances: [{ name: 'Tap tails', quantity: 1, unitCostPence: 0 }] }),
      ),
    ).rejects.toBeInstanceOf(QuoteEditRejectedError);
  });

  it('marks an unpriced part on its line for a person to source', async () => {
    const business = seeded.first;
    const jobId = await newJob(business);
    await draftAgentQuote(t.db, business, draftInput(jobId, { unresolved: 'No price for a basin waste' }));
    const tap = (await current(business, jobId)).lines.find((line) => line.lineKey === 'line-1')!;
    expect(tap.unresolved).toBe('No price for a basin waste');
    expect(tap.checkThis).toBe(true);
  });

  it('keeps a material the customer supplies on the line as a flag and charges nothing for it', async () => {
    const business = seeded.first;
    const jobId = await newJob(business);
    await draftAgentQuote(
      t.db,
      business,
      draftInput(jobId, {
        materials: [{ ref: 'sku:MAT-TAP-CART-35', quantity: 1, customerSupplies: true }],
        allowances: [{ name: 'Mixer tap', quantity: 1, unitCostPence: 0, customerSupplies: true }],
      }),
    );
    const tap = (await current(business, jobId)).lines.find((line) => line.lineKey === 'line-1')!;
    expect(tap.materials).toHaveLength(2);
    expect(tap.materials.every((m) => m.customerSupplies)).toBe(true);
    expect(tap.materialsCostPence).toBe(0);
    expect(tap.materialsPence).toBe(0);
  });
});

describe('the price list searched by words', () => {
  it('finds items by any word of the name, best match first, and nothing for no words', async () => {
    const business = seeded.first;
    const found = await at(business)((scope) => searchMaterialsCatalogue(scope, ['cartridge', 'tap']));
    expect(found[0]).toMatchObject({ ref: 'sku:MAT-TAP-CART-35' });
    expect(found.every((item) => /cartridge|tap/i.test(item.name))).toBe(true);
    expect(await at(business)((scope) => searchMaterialsCatalogue(scope, ['zz', '%']))).toEqual([]);
    // Another business's price list is never searched.
    const other = await at(seeded.second)((scope) => searchMaterialsCatalogue(scope, ['cartridge']));
    expect(other.every((item) => item.ref !== 'sku:NOT-THEIRS')).toBe(true);
  });
});

describe("a handyman's own materials on his own price", () => {
  it('shows him the materials at cost, and the band moves the labour only', async () => {
    const business = seeded.first;
    const jobId = await newJob(business);
    await draftAgentQuote(t.db, business, draftInput(jobId));
    const version = await current(business, jobId);
    const range = (await at(business)((scope) => guideRangeOf(scope, jobId)))!;
    expect(version.materialsPence).toBeGreaterThan(0);
    expect(range.materials).toEqual(jobMaterialsOf(version));
    expect(range.materials[0]!.items[0]).toMatchObject({
      ref: 'sku:MAT-TAP-CART-35',
      unitCostPence: 899,
      estimate: false,
      customerSupplies: false,
    });
    // Narrower than a band on the whole price: the materials in it do not move.
    const whole = priceBand(version.totalPence, 10);
    expect(range).toMatchObject(priceBand(version.totalPence, 10, version.materialsPence));
    expect(range.highPence - range.lowPence).toBeLessThanOrEqual(whole.highPence - whole.lowPence);
    const labour = version.totalPence - version.materialsPence;
    expect(range.highPence).toBe(Math.floor((version.materialsPence + labour * 1.1) / 100) * 100);
  });

  it('lets him add, remove, change how many and mark customer supplies, with the band moved by the change', async () => {
    const business = seeded.first;
    const dev = business.parties.contractor;
    const jobId = await newJob(business);
    await draftAgentQuote(t.db, business, draftInput(jobId));
    const handy = await current(business, jobId);
    const range = (await at(business)((scope) => guideRangeOf(scope, jobId)))!;
    const markupBps = range.materialsMarkupBps;

    // Two cartridges, and brackets for the shelves that are not on the price list.
    const tapItems = [{ ref: 'sku:MAT-TAP-CART-35', quantity: 2, unitCostPence: 899 }];
    const shelfItems = [{ ref: 'Shelf brackets', quantity: 6, unitCostPence: 250 }];
    const ownPence =
      lineMaterialsAtMarkup(tapItems, markupBps) + lineMaterialsAtMarkup(shelfItems, markupBps);
    const delta = ownMaterialsDeltaPence(handy.materialsPence, ownPence);
    expect(delta).toBeGreaterThan(0);
    const materials = [
      { lineKey: 'line-1', items: [{ ref: 'sku:MAT-TAP-CART-35', quantity: 2 }] },
      { lineKey: 'line-2', items: [{ name: 'Shelf brackets', quantity: 6, unitCostPence: 250 }] },
    ];

    // Handy's price with his materials on it, labour unmoved, is inside his band; the top of the old band plus the change is its top.
    const outside = await at(business)((scope) =>
      proposeOwnPrice(scope, {
        jobId,
        handymanPartyId: dev,
        pricePence: range.highPence + delta + 100,
        materials,
        by: partyActor(dev),
      }),
    );
    expect(outside).toMatchObject({
      ok: false,
      reason: 'above_band',
      band: { lowPence: range.lowPence + delta, highPence: range.highPence + delta },
    });

    const shown = (await at(business)((scope) =>
      ownPricePayByPound(scope, { jobId, handymanPartyId: dev }),
    ))!;
    const offer = await at(business)((scope) =>
      proposeOwnPrice(scope, {
        jobId,
        handymanPartyId: dev,
        pricePence: handy.totalPence + delta,
        materials,
        by: partyActor(dev),
      }),
    );
    if (!offer.ok) throw new Error(`refused: ${offer.reason}`);
    const own = (await at(business)((scope) => loadQuoteVersion(scope, offer.versionId)))!;
    // The lines still add up to his price, and the materials are his.
    expect(own.lines.reduce((sum, line) => sum + line.linePence, 0)).toBe(handy.totalPence + delta);
    expect(own.materialsPence).toBe(ownPence);
    const tap = own.lines.find((line) => line.lineKey === 'line-1')!;
    const shelves = own.lines.find((line) => line.lineKey === 'line-2')!;
    expect(tap.materials).toMatchObject([{ skuCode: 'MAT-TAP-CART-35', quantity: 2 }]);
    expect(tap.materialsCostPence).toBe(1798);
    expect(shelves.materials).toMatchObject([{ name: 'Shelf brackets', quantity: 6, estimate: true }]);
    expect(shelves.materialsCostPence).toBe(1500);
    // His labour did not move, so his pay is what the offer form showed him at Handy's price:
    // materials never move it.
    expect(offer.payPence).toBe(shown.payByPound[(handy.totalPence - shown.minPence) / 100]);
    // Handy's own version is untouched.
    expect((await current(business, jobId)).materialsPence).toBe(handy.materialsPence);

    // Marking the cartridge as the customer's takes its charge off, and the band comes down with it.
    const joel = business.parties.vatContractor;
    const supplied = [
      { lineKey: 'line-1', items: [{ ref: 'sku:MAT-TAP-CART-35', quantity: 1, customerSupplies: true }] },
    ];
    const down = ownMaterialsDeltaPence(handy.materialsPence, 0);
    expect(down).toBeLessThan(0);
    const cheaper = await at(business)((scope) =>
      proposeOwnPrice(scope, {
        jobId,
        handymanPartyId: joel,
        pricePence: handy.totalPence + down,
        materials: supplied,
        by: partyActor(joel),
      }),
    );
    if (!cheaper.ok) throw new Error(`refused: ${cheaper.reason}`);
    const theirs = (await at(business)((scope) => loadQuoteVersion(scope, cheaper.versionId)))!;
    expect(theirs.materialsPence).toBe(0);
    expect(theirs.lines.find((line) => line.lineKey === 'line-1')!.materials).toMatchObject([
      { skuCode: 'MAT-TAP-CART-35', customerSupplies: true },
    ]);
  });

  it('refuses a material that is not on the price list, a line that is not on the job, and a part with no cost', async () => {
    const business = seeded.first;
    const dev = business.parties.contractor;
    const jobId = await newJob(business);
    await draftAgentQuote(t.db, business, draftInput(jobId));
    const handy = await current(business, jobId);
    const offer = (materials: Parameters<typeof proposeOwnPrice>[1]['materials']) =>
      at(business)((scope) =>
        proposeOwnPrice(scope, {
          jobId,
          handymanPartyId: dev,
          pricePence: handy.totalPence,
          materials,
          by: partyActor(dev),
        }),
      );
    expect(
      await offer([{ lineKey: 'line-1', items: [{ ref: 'sku:NOT-A-CODE', quantity: 1 }] }]),
    ).toMatchObject({
      ok: false,
      reason: 'unknown_material',
    });
    expect(await offer([{ lineKey: 'line-9', items: [] }])).toMatchObject({
      ok: false,
      reason: 'unknown_line',
    });
    expect(await offer([{ lineKey: 'line-2', items: [{ name: 'Brackets', quantity: 2 }] }])).toMatchObject({
      ok: false,
      reason: 'material_needs_cost',
    });
  });
});
