/**
 * Materials in quotes (the founder's decisions of 23 Nov 2026): Handy AI's allowance for a part the
 * price list does not hold, a material the customer supplies as a flag, the price list searched by
 * words, and the guide band on labour only.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { lineMaterialsAtMarkup, priceBand } from '@handy-os/domain';
import { and, eq } from 'drizzle-orm';
import { searchMaterialsCatalogue } from './agent-reads';
import { jobMaterialsOf, materialsMarkupBpsOf } from './job-materials';
import { guideRangeOf } from './picks';
import { draftAgentQuote, QuoteEditRejectedError, type AgentDraftInput } from './price-writer';
import { loadQuoteForJob } from './quotes';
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

describe('the materials in Handy’s guide', () => {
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
});
