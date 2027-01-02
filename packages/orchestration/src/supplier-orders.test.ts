/**
 * A booked job's parts, listed by merchant. The intent is the approved plan for ordering materials
 * (part 1: show each booked job's parts by merchant): code lists each price-list material of what the
 * customer agreed under its SKU's merchant, at the branch nearest his way that is open by his start,
 * once the deposit is paid and a lead has held the job past `picks.hand_back_minutes`. Customer-supplied
 * parts and estimates are left out; a moved day or a new lead lists again; a cancel takes the lists
 * back; the handyman reads names, quantities and item numbers and never a cost; and one business's
 * lists are never another's.
 *
 * An embedded Postgres with the two seeded businesses. Everyone and every branch here is invented.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { systemActor, type MaterialSupplier } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, type BusinessScope } from '@handy-os/db';
import { appendBookingEvent } from '@handy-os/scheduling';
import {
  createTestDatabase,
  seedTestBusinesses,
  addSeedQuoteMaterial,
  snapshotTestDatabase,
  type SeededBusiness,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { and, eq } from 'drizzle-orm';
import { assignLead, releaseLead } from './assignments';
import { cancelJob } from './job-cancel';
import { addTestHandyman, addTestJob, milesNorth, TEST_CENTRE } from './testing';
import {
  listMerchantBranches,
  nearestBranch,
  prepareSupplierOrders,
  saveMerchantBranch,
  supplierCostingOf,
  supplierPartsFor,
  sweepSupplierOrders,
  withdrawSupplierOrders,
} from './supplier-orders';
import { loadPrincipal } from '@handy-os/identity';

const TEST = systemActor('supplier-orders-test');
/** The deposit was paid and the lead assigned at 11:05 on Monday 5 October; two hours on, his hand-back hour has passed. */
const ASSIGNED = new Date('2026-10-05T10:05:00Z');
const AFTER_HAND_BACK = () => new Date('2026-10-05T12:05:00Z');

let t: TestDatabase;
let seeded: SeededBusinesses;
let reset: () => Promise<void>;
let skuIds: Record<string, string>;
let branchIds: Record<string, string>;

const inFirst = <T>(work: (scope: BusinessScope) => Promise<T>) => withBusiness(t.db, seeded.first, work);

async function addSku(
  scope: BusinessScope,
  sku: { code: string; supplier: MaterialSupplier; itemNumber: string; costPence: number; name: string },
): Promise<string> {
  const id = randomUUID();
  await scope.tx.insert(schema.skus).values({
    id,
    businessId: scope.businessId,
    code: sku.code,
    kind: 'material',
    name: sku.name,
    category: 'plumbing_minor',
    unitCostPence: sku.costPence,
    supplier: sku.supplier,
    supplierItemNumber: sku.itemNumber,
  });
  await appendEvent(scope, {
    type: 'sku.added',
    actor: TEST,
    subjectId: id,
    payload: { code: sku.code, kind: 'material', category: 'plumbing_minor' },
    idempotencyKey: `test:sku.added:${id}`,
  });
  return id;
}

/** A material on a line of the seeded quote, as the engine records one. */
async function addMaterial(
  scope: BusinessScope,
  business: SeededBusiness,
  line: 0 | 1,
  material:
    | { skuId: string; quantity: number; unitCostPence: number; customerSupplies?: boolean }
    | { name: string; quantity: number; unitCostPence: number },
): Promise<void> {
  await addSeedQuoteMaterial(scope, {
    quoteLineId: business.quoteLineIds[line],
    jobId: business.jobId,
    ...('skuId' in material
      ? {
          skuId: material.skuId,
          quantity: material.quantity,
          unitCostPence: material.unitCostPence,
          customerSupplies: material.customerSupplies,
        }
      : { name: material.name, quantity: material.quantity, unitCostPence: material.unitCostPence }),
  });
}

/** The lists made by the test, not the seed's own, which setup withdrew at ASSIGNED. */
const prepared = async (scope: BusinessScope, jobId: string) =>
  (
    await scope.tx
      .select()
      .from(schema.supplierOrders)
      .where(
        and(eq(schema.supplierOrders.businessId, scope.businessId), eq(schema.supplierOrders.jobId, jobId)),
      )
  ).filter((order) => order.withdrawnAt?.getTime() !== ASSIGNED.getTime());

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  const first = seeded.first;
  await inFirst(async (scope) => {
    // His base is the middle of Nottingham; the job is eight miles north of it.
    await scope.tx
      .update(schema.properties)
      .set(milesNorth(8))
      .where(
        and(eq(schema.properties.businessId, scope.businessId), eq(schema.properties.id, first.propertyId)),
      );
    await appendEvent(scope, {
      type: 'property.address_recorded',
      actor: TEST,
      subjectId: first.propertyId,
      payload: {},
      idempotencyKey: `test:placed:${first.propertyId}`,
    });
    // The seeded job is paid for and booked, though the seed leaves its stage at scoping.
    await scope.tx
      .update(schema.jobs)
      .set({ stage: 'scheduled' })
      .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, first.jobId)));
    await appendEvent(scope, {
      type: 'job.stage_changed',
      actor: TEST,
      subjectId: first.jobId,
      payload: { from: 'scoping', to: 'scheduled' },
      idempotencyKey: `test:scheduled:${first.jobId}`,
      jobId: first.jobId,
    });
    // He took the job when the deposit was paid; the seed stamps the real clock.
    await scope.tx
      .update(schema.assignments)
      .set({ assignedAt: ASSIGNED })
      .where(
        and(
          eq(schema.assignments.businessId, scope.businessId),
          eq(schema.assignments.id, first.assignmentId),
        ),
      );
    await appendEvent(scope, {
      type: 'assignment.made',
      actor: TEST,
      subjectId: first.assignmentId,
      payload: { jobId: first.jobId, contractorPartyId: first.parties.contractor, role: 'lead' },
      idempotencyKey: `test:assigned:${first.assignmentId}`,
      jobId: first.jobId,
    });
    // The seeded list is a bare row for the tables; the lists under test are made from the quote.
    await withdrawSupplierOrders(scope, { jobId: first.jobId, reason: 'work_changed', by: TEST }, ASSIGNED);
    skuIds = {
      screws: await addSku(scope, {
        code: 'T-SFX-SCREWS',
        supplier: 'screwfix',
        itemNumber: '1001A',
        costPence: 400,
        name: 'Test wood screws',
      }),
      sealant: await addSku(scope, {
        code: 'T-SFX-SEAL',
        supplier: 'screwfix',
        itemNumber: '1002B',
        costPence: 650,
        name: 'Test sealant',
      }),
      owned: await addSku(scope, {
        code: 'T-SFX-OWN',
        supplier: 'screwfix',
        itemNumber: '1003C',
        costPence: 900,
        name: 'Test grab adhesive',
      }),
      sand: await addSku(scope, {
        code: 'T-JEW-SAND',
        supplier: 'jewson',
        itemNumber: '2001J',
        costPence: 1200,
        name: 'Test building sand',
      }),
    };
    // Screws on both lines are one item; the quote allowed 380 each, the price list now says 400.
    await addMaterial(scope, first, 0, { skuId: skuIds.screws!, quantity: 2, unitCostPence: 380 });
    await addMaterial(scope, first, 1, { skuId: skuIds.screws!, quantity: 1, unitCostPence: 380 });
    await addMaterial(scope, first, 1, { skuId: skuIds.sealant!, quantity: 1, unitCostPence: 650 });
    await addMaterial(scope, first, 0, { skuId: skuIds.sand!, quantity: 3, unitCostPence: 1200 });
    // The customer supplies this one, and this one is an estimate for a part the list does not hold.
    await addMaterial(scope, first, 0, {
      skuId: skuIds.owned!,
      quantity: 1,
      unitCostPence: 900,
      customerSupplies: true,
    });
    await addMaterial(scope, first, 1, { name: 'Odd bracket, estimated', quantity: 1, unitCostPence: 500 });
    const branch = async (
      merchant: MaterialSupplier,
      name: string,
      point: { latitude: number; longitude: number },
      opensAt: string,
    ) =>
      (
        await saveMerchantBranch(
          scope,
          { merchant, name, postcode: 'NG1 1AA', point, opensAt, active: true },
          TEST,
          new Date('2026-10-01T09:00:00Z'),
        )
      ).id;
    branchIds = {
      // Screwfix: one on his way, one that would be nearer the job but opens after he starts, one behind him.
      onTheWay: await branch('screwfix', 'Bbb on the way', milesNorth(4), '07:00'),
      opensLate: await branch('screwfix', 'Aaa at the job', milesNorth(8), '09:00'),
      behind: await branch(
        'screwfix',
        'Ccc behind him',
        { latitude: TEST_CENTRE.latitude - 3 / 69.1, longitude: TEST_CENTRE.longitude },
        '07:00',
      ),
      jewson: await branch('jewson', 'Jewson test yard', milesNorth(2), '07:30'),
    };
  });
  reset = await snapshotTestDatabase(t);
}, 180_000);
beforeEach(async () => reset());
afterAll(() => t.close());

describe('the lists made for a booked job', () => {
  it('makes one list for each merchant, at the nearest branch open by his start, with cost beside the allowance', async () => {
    const first = seeded.first;
    await inFirst(async (scope) => {
      const done = await prepareSupplierOrders(scope, first.jobId, AFTER_HAND_BACK());
      expect(done.prepared).toBe(2);
      const orders = (await prepared(scope, first.jobId)).filter((order) => order.state === 'prepared');
      const byMerchant = Object.fromEntries(orders.map((order) => [order.merchant, order]));
      expect(Object.keys(byMerchant).sort()).toEqual(['jewson', 'screwfix']);
      // Not the closed one at the job, which would tie on the drive: and not the one behind him.
      expect(byMerchant.screwfix!.branchId).toBe(branchIds.onTheWay);
      expect(byMerchant.jewson!.branchId).toBe(branchIds.jewson);
      expect(byMerchant.screwfix!.day).toBe('2026-10-07');
      expect(byMerchant.screwfix!.assignmentId).toBe(first.assignmentId);

      const costing = (await supplierCostingOf(scope, first.jobId))!;
      const screwfix = costing.orders.find((order) => order.merchant === 'screwfix')!;
      // Screws 3 at 400 and sealant 1 at 650 cost 1850; the quote allowed 3 at 380 and 650, 1790.
      expect(
        screwfix.lines.map((line) => [line.itemNumber, line.quantity, line.costPence, line.allowancePence]),
      ).toEqual([
        ['1002B', 1, 650, 650],
        ['1001A', 3, 1200, 1140],
      ]);
      expect([screwfix.costPence, screwfix.allowancePence, screwfix.gapPence]).toEqual([1850, 1790, 60]);
      const jewson = costing.orders.find((order) => order.merchant === 'jewson')!;
      expect([jewson.costPence, jewson.allowancePence, jewson.gapPence]).toEqual([3600, 3600, 0]);
      expect([costing.costPence, costing.allowancePence, costing.gapPence]).toEqual([5450, 5390, 60]);
    });
  });

  it('leaves out parts the customer supplies, estimates, and items no merchant stocks', async () => {
    await inFirst(async (scope) => {
      await prepareSupplierOrders(scope, seeded.first.jobId, AFTER_HAND_BACK());
      const listed = (await supplierCostingOf(scope, seeded.first.jobId))!.orders.flatMap((order) =>
        order.lines.map((line) => line.name),
      );
      expect(listed.sort()).toEqual(['Test building sand', 'Test sealant', 'Test wood screws']);
    });
  });

  it('makes none for a job whose deposit is not paid, whoever leads it', async () => {
    const first = seeded.first;
    const unpaid = await addTestJob(t.db, seeded.first, {
      customerPartyId: first.parties.customer,
      postcode: 'NG1 1AA',
      skills: ['plumbing'],
    });
    await inFirst(async (scope) => {
      await assignLead(
        scope,
        { jobId: unpaid, contractorPartyId: first.parties.contractor, by: TEST },
        new Date('2026-10-01T09:00:00Z'),
        {
          tellCustomer: false,
          tellHandyman: false,
        },
      );
      expect(await prepareSupplierOrders(scope, unpaid, AFTER_HAND_BACK())).toEqual({
        prepared: 0,
        withdrawn: 0,
      });
    });
  });

  it('waits until the lead has held the job past his hand-back time', async () => {
    await inFirst(async (scope) => {
      const [lead] = await scope.tx
        .select({ at: schema.assignments.assignedAt })
        .from(schema.assignments)
        .where(
          and(
            eq(schema.assignments.businessId, scope.businessId),
            eq(schema.assignments.id, seeded.first.assignmentId),
          ),
        );
      const justBefore = new Date(lead!.at.getTime() + 59 * 60_000);
      const early = await prepareSupplierOrders(scope, seeded.first.jobId, justBefore);
      expect(early.prepared).toBe(0);
      const due = await prepareSupplierOrders(
        scope,
        seeded.first.jobId,
        new Date(lead!.at.getTime() + 60 * 60_000),
      );
      expect(due.prepared).toBe(2);
    });
  });

  it('leaves a list that still holds as it is, and lists again for a moved day', async () => {
    const first = seeded.first;
    await inFirst(async (scope) => {
      const now = AFTER_HAND_BACK();
      await prepareSupplierOrders(scope, first.jobId, now);
      const again = await prepareSupplierOrders(scope, first.jobId, now);
      expect(again).toEqual({ prepared: 0, withdrawn: 0 });

      // The customer's day moves a week: the booking stands on the new day.
      await scope.tx
        .update(schema.bookings)
        .set({ firstDay: '2026-10-14', lastDay: '2026-10-14', days: ['2026-10-14'] })
        .where(
          and(eq(schema.bookings.businessId, scope.businessId), eq(schema.bookings.id, first.bookingId)),
        );
      await appendBookingEvent(scope, {
        type: 'booking.confirmed',
        actor: TEST,
        subjectId: first.bookingId,
        payload: { contractorPartyId: first.parties.contractor, day: '2026-10-14', slot: 'am', days: 1 },
        idempotencyKey: `test:moved:${first.bookingId}`,
        jobId: first.jobId,
      });
      expect(await prepareSupplierOrders(scope, first.jobId, now)).toEqual({ prepared: 2, withdrawn: 2 });
      const all = await prepared(scope, first.jobId);
      expect(all.filter((o) => o.state === 'withdrawn').map((o) => o.withdrawnReason)).toEqual([
        'day_changed',
        'day_changed',
      ]);
      expect(all.filter((o) => o.state === 'prepared').map((o) => o.day)).toEqual([
        '2026-10-14',
        '2026-10-14',
      ]);
    });
  });

  it('lists again for a new lead, and not at all while the new lead is within his hand-back time', async () => {
    const first = seeded.first;
    const newLead = await addTestHandyman(t.db, seeded.first, {
      skills: ['plumbing'],
      now: new Date('2026-10-01T09:00:00Z'),
    });
    await inFirst(async (scope) => {
      const now = AFTER_HAND_BACK();
      await prepareSupplierOrders(scope, first.jobId, now);
      // Ben gives the job to the other seeded handyman, with the day booked to him.
      await releaseLead(scope, first.jobId, TEST, now, 'reassigned');
      // assignLead moves the confirmed booking to him: his diary holds Wednesday morning.
      await assignLead(scope, { jobId: first.jobId, contractorPartyId: newLead, by: TEST }, now, {
        tellCustomer: false,
        tellHandyman: false,
      });
      // Just assigned: the old lists go and no new one is made yet.
      expect(await prepareSupplierOrders(scope, first.jobId, now)).toEqual({ prepared: 0, withdrawn: 2 });
      // An hour on, the new lead's lists are made for the new assignment.
      const later = new Date(now.getTime() + 61 * 60_000);
      expect(await prepareSupplierOrders(scope, first.jobId, later)).toEqual({ prepared: 2, withdrawn: 0 });
      const all = await prepared(scope, first.jobId);
      expect(
        all.filter((o) => o.state === 'withdrawn').every((o) => o.withdrawnReason === 'lead_changed'),
      ).toBe(true);
      const live = all.filter((o) => o.state === 'prepared');
      expect(live).toHaveLength(2);
      expect(live.every((o) => o.assignmentId !== first.assignmentId)).toBe(true);
    });
  });

  it('lists again when the agreed work changes: a part taken off its merchant leaves that merchant with no list', async () => {
    const first = seeded.first;
    await inFirst(async (scope) => {
      const now = AFTER_HAND_BACK();
      await prepareSupplierOrders(scope, first.jobId, now);
      // The sand is no longer a Jewson item.
      await scope.tx
        .update(schema.skus)
        .set({ supplier: 'fixture-supplies' })
        .where(and(eq(schema.skus.businessId, scope.businessId), eq(schema.skus.id, skuIds.sand!)));
      await appendEvent(scope, {
        type: 'sku.added',
        actor: TEST,
        subjectId: skuIds.sand!,
        payload: { code: 'T-JEW-SAND', kind: 'material', category: 'plumbing_minor' },
        idempotencyKey: `test:sand-moved:${skuIds.sand}`,
      });
      expect(await prepareSupplierOrders(scope, first.jobId, now)).toEqual({ prepared: 0, withdrawn: 1 });
      const live = (await prepared(scope, first.jobId)).filter((o) => o.state === 'prepared');
      expect(live.map((o) => o.merchant)).toEqual(['screwfix']);
    });
  });

  it('is taken back by a cancel, and a second look changes nothing', async () => {
    const first = seeded.first;
    await inFirst(async (scope) => {
      const now = AFTER_HAND_BACK();
      await prepareSupplierOrders(scope, first.jobId, now);
      expect(
        await withdrawSupplierOrders(scope, { jobId: first.jobId, reason: 'job_cancelled', by: TEST }, now),
      ).toBe(2);
      expect(
        await withdrawSupplierOrders(scope, { jobId: first.jobId, reason: 'job_cancelled', by: TEST }, now),
      ).toBe(0);
      expect(
        (await prepared(scope, first.jobId)).every(
          (o) => o.state === 'withdrawn' && o.withdrawnReason === 'job_cancelled',
        ),
      ).toBe(true);
      expect(await supplierCostingOf(scope, first.jobId)).toBeUndefined();
    });
  });

  it('is taken back by Ben’s own cancel of the job', async () => {
    const first = seeded.first;
    const principal = await withBusiness(t.db, seeded.first, (scope) =>
      loadPrincipal(scope, first.parties.operator),
    );
    await inFirst(async (scope) => {
      const now = AFTER_HAND_BACK();
      await prepareSupplierOrders(scope, first.jobId, now);
      await cancelJob(scope, { jobId: first.jobId, by: principal! }, now);
      const all = await prepared(scope, first.jobId);
      expect(all.length).toBeGreaterThan(0);
      expect(all.filter((o) => o.state === 'prepared')).toEqual([]);
      expect(
        all.filter((o) => o.state === 'withdrawn').every((o) => o.withdrawnReason === 'job_cancelled'),
      ).toBe(true);
    });
  });

  it('is made by the sweep, which also takes back a list whose job no longer holds one', async () => {
    const first = seeded.first;
    await inFirst(async (scope) => {
      const now = AFTER_HAND_BACK();
      const swept = await sweepSupplierOrders(scope, now);
      expect(swept.failed).toEqual([]);
      expect(swept.prepared).toBe(2);
      expect((await supplierCostingOf(scope, first.jobId))!.orders).toHaveLength(2);
    });
  });
});

describe('what the handyman is shown', () => {
  it('names the branch, items, quantities and item numbers, and no cost, price or margin', async () => {
    const first = seeded.first;
    await inFirst(async (scope) => {
      await prepareSupplierOrders(scope, first.jobId, AFTER_HAND_BACK());
      const shown = (await supplierPartsFor(scope, [first.jobId], first.parties.contractor)).get(
        first.jobId,
      )!;
      expect(
        shown.map((part) => [
          part.merchantName,
          part.branch?.name,
          part.items.map((i) => [i.quantity, i.name, i.itemNumber]),
        ]),
      ).toEqual([
        ['Jewson', 'Jewson test yard', [[3, 'Test building sand', '2001J']]],
        [
          'Screwfix',
          'Bbb on the way',
          [
            [1, 'Test sealant', '1002B'],
            [3, 'Test wood screws', '1001A'],
          ],
        ],
      ]);
      // Every number in his answer is a quantity: none is one of the costs, allowances or totals.
      const text = JSON.stringify(shown);
      expect(text).not.toMatch(/cost|price|margin|allowance|pence/i);
      for (const pence of ['400', '650', '1200', '1850', '1790', '3600', '380'])
        expect(text).not.toContain(`:${pence}`);
    });
  });

  it('shows another handyman nothing of a job he does not lead', async () => {
    const first = seeded.first;
    await inFirst(async (scope) => {
      await prepareSupplierOrders(scope, first.jobId, AFTER_HAND_BACK());
      expect((await supplierPartsFor(scope, [first.jobId], first.parties.vatContractor)).size).toBe(0);
    });
  });
});

describe('the two businesses', () => {
  it('keep their lists and branches apart', async () => {
    const [first, second] = [seeded.first, seeded.second];
    await inFirst((scope) => prepareSupplierOrders(scope, first.jobId, AFTER_HAND_BACK()));
    await withBusiness(t.db, seeded.second, async (scope) => {
      // The second business sees only its own seeded order, branch and nothing of the first's.
      const orders = await scope.tx.select({ id: schema.supplierOrders.id }).from(schema.supplierOrders);
      expect(orders.map((o) => o.id)).toEqual([second.supplierOrderId]);
      expect((await listMerchantBranches(scope)).map((b) => b.id)).toEqual([second.merchantBranchId]);
      expect(await supplierCostingOf(scope, first.jobId)).toBeUndefined();
      expect((await supplierPartsFor(scope, [first.jobId], first.parties.contractor)).size).toBe(0);
    });
    await inFirst(async (scope) => {
      const branches = await listMerchantBranches(scope);
      expect(branches.map((b) => b.id)).not.toContain(second.merchantBranchId);
    });
  });
});

describe('the nearest branch', () => {
  const branch = (name: string, miles: number, opensAt: string) => ({
    id: name,
    name,
    opensAt,
    ...milesNorth(miles),
  });
  const route = { base: TEST_CENTRE, job: milesNorth(8), start: '08:00' };

  it('adds least to the drive from his base to his first job, among branches open by his start', () => {
    expect(nearestBranch([branch('behind', -3, '07:00'), branch('on-the-way', 4, '07:00')], route)?.id).toBe(
      'on-the-way',
    );
    expect(
      nearestBranch([branch('closed-at-job', 8, '08:01'), branch('on-the-way', 4, '08:00')], route)?.id,
    ).toBe('on-the-way');
  });

  it('names none when none is open in time, or nothing says where he goes', () => {
    expect(nearestBranch([branch('late', 4, '09:00')], route)).toBeNull();
    expect(nearestBranch([branch('any', 4, '07:00')], { base: null, job: null, start: '08:00' })).toBeNull();
  });
});
