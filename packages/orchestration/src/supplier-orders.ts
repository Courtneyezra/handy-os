/**
 * A job's parts, listed by merchant. Code makes every list, never a model: once the deposit is paid
 * and a lead has held the job past `picks.hand_back_minutes`, each price-list material of what the
 * customer agreed (`agreedLinesOf`) is grouped under its SKU's merchant. Parts the customer supplies,
 * estimates and receipts are left out: they stay on the receipt route. Nothing is issued, bought or
 * posted; the list is what the handyman is shown he collects and what Ben compares with the quote.
 *
 *   `prepareSupplierOrders`   one job, idempotent: lists what is missing, and withdraws a list made for
 *                             an agreed version, day or lead that no longer holds the job.
 *   `sweepSupplierOrders`     every job that could have a list or holds one; the worker's clock.
 *   `withdrawSupplierOrders`  a cancel takes the job's lists back.
 *
 * The cost on each line is the price list's cost before VAT when the list was made, recorded beside
 * the quote's own allowance for the same parts. A gap between them never reprices the job.
 */
import { randomUUID } from 'node:crypto';
import {
  isMaterialSupplier,
  MATERIAL_SUPPLIER_NAMES,
  systemActor,
  type Actor,
  type DeskSupplierOrder,
  type DeskSupplierOrders,
  type MaterialSupplier,
  type MerchantBranchSave,
  type MerchantBranchView,
  type PartsByMerchant,
  type SupplierOrderWithdrawal,
} from '@handy-os/contracts';
import { appendEvent, schema, type BusinessScope } from '@handy-os/db';
import { lineMaterialsCost } from '@handy-os/domain';
import { loadPaidCheckout } from '@handy-os/money';
import { agreedLinesOf, materialSourceOf, type PricedMaterial } from '@handy-os/quoting';
import { distanceMiles, ukParts, type LatLng } from '@handy-os/scheduling';
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { readHandBackMinutes } from './settings';

const {
  assignments,
  bookings,
  contractorProfiles,
  jobs,
  merchantBranches,
  properties,
  skus,
  supplierOrderLines,
  supplierOrders,
} = schema;

const ORDERS = systemActor('supplier-orders');
const MINUTE = 60_000;
/** Before the work starts: the stages a job holds a day that is not yet worked. */
const OPEN_STAGES = ['accepted', 'scheduled'] as const;
/** A first job with no start on record is read as starting at eight. */
const UNKNOWN_START = '08:00';

interface WantedLine {
  skuId: string;
  name: string;
  supplierItemNumber: string;
  quantity: number;
  unitCostPence: number;
  allowancePence: number;
}

interface Wanted {
  assignmentId: string;
  day: string;
  quoteVersionId: string;
  byMerchant: Map<MaterialSupplier, WantedLine[]>;
  /** Where he is going first that day, and when. */
  firstStop: { point: LatLng | null; start: string };
  base: LatLng | null;
}

/** The stage a job's lists can stand at: paid for or booked and not yet started. */
const holdsLists = (job: { stage: string; closedAt: Date | null }): boolean =>
  !job.closedAt && (OPEN_STAGES as readonly string[]).includes(job.stage);

/**
 * What the job's lists should be now, or null when none should stand: the job is not paid for, has no
 * lead who has held it past his hand-back time, or has no day booked for him.
 */
async function wantedFor(scope: BusinessScope, jobId: string, now: Date): Promise<Wanted | null> {
  const [job] = await scope.tx
    .select({ stage: jobs.stage, closedAt: jobs.closedAt })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
  if (!job || !holdsLists(job)) return null;
  if (!(await loadPaidCheckout(scope, jobId))) return null;

  const [lead] = await scope.tx
    .select({
      id: assignments.id,
      partyId: assignments.contractorPartyId,
      assignedAt: assignments.assignedAt,
    })
    .from(assignments)
    .where(
      and(
        eq(assignments.businessId, scope.businessId),
        eq(assignments.jobId, jobId),
        eq(assignments.role, 'lead'),
        isNull(assignments.releasedAt),
      ),
    );
  if (!lead) return null;
  if (now.getTime() < lead.assignedAt.getTime() + (await readHandBackMinutes(scope)) * MINUTE) return null;

  const [booking] = await scope.tx
    .select({ day: bookings.firstDay })
    .from(bookings)
    .where(
      and(
        eq(bookings.businessId, scope.businessId),
        eq(bookings.jobId, jobId),
        eq(bookings.contractorPartyId, lead.partyId),
        eq(bookings.status, 'confirmed'),
        isNull(bookings.changeOfBookingId),
      ),
    )
    .orderBy(asc(bookings.firstDay))
    .limit(1);
  if (!booking) return null;

  const agreed = await agreedLinesOf(scope, jobId);
  if (!agreed) return null;
  const byMerchant = await linesByMerchant(
    scope,
    agreed.lines.map(({ line }) => line.materials),
  );
  const [profile] = await scope.tx
    .select({ latitude: contractorProfiles.baseLatitude, longitude: contractorProfiles.baseLongitude })
    .from(contractorProfiles)
    .where(
      and(eq(contractorProfiles.businessId, scope.businessId), eq(contractorProfiles.partyId, lead.partyId)),
    );
  return {
    assignmentId: lead.id,
    day: booking.day,
    quoteVersionId: agreed.versionId,
    byMerchant,
    firstStop: await firstStopOf(scope, lead.partyId, booking.day),
    base:
      profile?.latitude != null && profile.longitude != null
        ? { latitude: profile.latitude, longitude: profile.longitude }
        : null,
  };
}

/**
 * Each price-list material under its SKU's merchant, a SKU once with its quantities added. A part the
 * customer supplies, an estimate, a receipt, or a SKU with no merchant or no item number is no part
 * of a list: it stays on the receipt route.
 */
async function linesByMerchant(
  scope: BusinessScope,
  materials: ReadonlyArray<readonly PricedMaterial[]>,
): Promise<Map<MaterialSupplier, WantedLine[]>> {
  const listed = materials
    .flat()
    .filter((material) => materialSourceOf(material) === 'price_list' && !material.customerSupplies);
  const skuIds = [...new Set(listed.map((material) => material.skuId!))];
  const out = new Map<MaterialSupplier, WantedLine[]>();
  if (!skuIds.length) return out;
  const rows = await scope.tx
    .select({
      id: skus.id,
      name: skus.name,
      kind: skus.kind,
      supplier: skus.supplier,
      itemNumber: skus.supplierItemNumber,
      unitCostPence: skus.unitCostPence,
    })
    .from(skus)
    .where(and(eq(skus.businessId, scope.businessId), inArray(skus.id, skuIds)));
  for (const row of rows.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))) {
    if (row.kind !== 'material' || !isMaterialSupplier(row.supplier) || !row.itemNumber?.trim()) continue;
    const mine = listed.filter((material) => material.skuId === row.id);
    const quantity = mine.reduce((sum, material) => sum + material.quantity, 0);
    const allowancePence = lineMaterialsCost(
      mine.map((material) => ({
        ref: row.id,
        quantity: material.quantity,
        unitCostPence: material.unitCostPence,
      })),
    );
    const held = out.get(row.supplier) ?? [];
    held.push({
      skuId: row.id,
      name: row.name,
      supplierItemNumber: row.itemNumber.trim(),
      quantity,
      unitCostPence: row.unitCostPence ?? mine[0]!.unitCostPence,
      allowancePence,
    });
    out.set(row.supplier, held);
  }
  return out;
}

/** His first job that day: where it is and when he starts, from his own confirmed bookings. */
async function firstStopOf(
  scope: BusinessScope,
  contractorPartyId: string,
  day: string,
): Promise<Wanted['firstStop']> {
  const [first] = await scope.tx
    .select({
      startsAt: bookings.startsAt,
      latitude: properties.latitude,
      longitude: properties.longitude,
    })
    .from(bookings)
    .innerJoin(jobs, and(eq(jobs.businessId, bookings.businessId), eq(jobs.id, bookings.jobId)))
    .leftJoin(properties, and(eq(properties.businessId, jobs.businessId), eq(properties.id, jobs.propertyId)))
    .where(
      and(
        eq(bookings.businessId, scope.businessId),
        eq(bookings.contractorPartyId, contractorPartyId),
        eq(bookings.status, 'confirmed'),
        isNull(bookings.changeOfBookingId),
        sql`${day}::date = any(${bookings.days})`,
      ),
    )
    .orderBy(sql`${bookings.startsAt} asc nulls last`, asc(bookings.jobId))
    .limit(1);
  const clock = first?.startsAt ? ukParts(first.startsAt) : null;
  return {
    point:
      first?.latitude != null && first.longitude != null
        ? { latitude: first.latitude, longitude: first.longitude }
        : null,
    start: clock
      ? `${String(clock.hour).padStart(2, '0')}:${String(clock.minute).padStart(2, '0')}`
      : UNKNOWN_START,
  };
}

/**
 * The merchant's branch nearest the way from his base to his first job: the least added to the drive,
 * of those open by his start. With only one end known, the nearest to it. Null when none is open in
 * time or nothing says where he goes.
 */
export function nearestBranch<
  B extends { id: string; name: string; latitude: number; longitude: number; opensAt: string },
>(branches: readonly B[], route: { base: LatLng | null; job: LatLng | null; start: string }): B | null {
  const open = branches.filter((branch) => branch.opensAt <= route.start);
  const ends = [route.base, route.job].filter((end): end is LatLng => end !== null);
  if (!ends.length) return null;
  const detour = (branch: B) =>
    ends.reduce(
      (sum, end) => sum + distanceMiles(end, { latitude: branch.latitude, longitude: branch.longitude }),
      0,
    );
  return (
    [...open].sort(
      (a, b) => detour(a) - detour(b) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id),
    )[0] ?? null
  );
}

type OrderRow = typeof supplierOrders.$inferSelect;

async function preparedOrders(scope: BusinessScope, jobId: string): Promise<OrderRow[]> {
  return scope.tx
    .select()
    .from(supplierOrders)
    .where(
      and(
        eq(supplierOrders.businessId, scope.businessId),
        eq(supplierOrders.jobId, jobId),
        eq(supplierOrders.state, 'prepared'),
      ),
    )
    .orderBy(asc(supplierOrders.merchant));
}

const partsKey = (lines: ReadonlyArray<{ skuId: string; quantity: number }>): string =>
  lines
    .map((line) => `${line.skuId}:${line.quantity}`)
    .sort()
    .join(',');

async function linesOfOrders(
  scope: BusinessScope,
  orderIds: readonly string[],
): Promise<Map<string, Array<{ skuId: string; quantity: number }>>> {
  const out = new Map<string, Array<{ skuId: string; quantity: number }>>();
  if (!orderIds.length) return out;
  const rows = await scope.tx
    .select({
      orderId: supplierOrderLines.orderId,
      skuId: supplierOrderLines.skuId,
      quantity: supplierOrderLines.quantity,
    })
    .from(supplierOrderLines)
    .where(
      and(
        eq(supplierOrderLines.businessId, scope.businessId),
        inArray(supplierOrderLines.orderId, [...orderIds]),
      ),
    );
  for (const row of rows) out.set(row.orderId, [...(out.get(row.orderId) ?? []), row]);
  return out;
}

async function withdraw(
  scope: BusinessScope,
  order: OrderRow,
  reason: SupplierOrderWithdrawal,
  by: Actor,
  now: Date,
): Promise<void> {
  await scope.tx
    .update(supplierOrders)
    .set({ state: 'withdrawn', withdrawnReason: reason, withdrawnAt: now })
    .where(and(eq(supplierOrders.businessId, scope.businessId), eq(supplierOrders.id, order.id)));
  await appendEvent(scope, {
    type: 'supplier_order.withdrawn',
    actor: by,
    subjectId: order.id,
    payload: { reason },
    idempotencyKey: `supplier_order.withdrawn:${order.id}`,
    occurredAt: now,
    jobId: order.jobId,
  });
}

/** Take back every list a job holds: a cancel. A second call changes nothing. */
export async function withdrawSupplierOrders(
  scope: BusinessScope,
  input: { jobId: string; reason: SupplierOrderWithdrawal; by: Actor },
  now: Date,
): Promise<number> {
  const held = await preparedOrders(scope, input.jobId);
  for (const order of held) await withdraw(scope, order, input.reason, input.by, now);
  return held.length;
}

/**
 * Bring a job's lists to what its agreed work, day and lead say: a list made for another version,
 * day or lead is withdrawn and the new one prepared; one that still holds is left as it is. Returns
 * how many were prepared and withdrawn.
 */
export async function prepareSupplierOrders(
  scope: BusinessScope,
  jobId: string,
  now: Date,
): Promise<{ prepared: number; withdrawn: number }> {
  const wanted = await wantedFor(scope, jobId, now);
  const held = await preparedOrders(scope, jobId);
  let withdrawn = 0;
  let prepared = 0;
  const kept = new Set<MaterialSupplier>();
  const lead = wanted
    ? wanted.assignmentId
    : (
        await scope.tx
          .select({ id: assignments.id })
          .from(assignments)
          .where(
            and(
              eq(assignments.businessId, scope.businessId),
              eq(assignments.jobId, jobId),
              eq(assignments.role, 'lead'),
              isNull(assignments.releasedAt),
            ),
          )
      )[0]?.id;
  const heldLines = await linesOfOrders(
    scope,
    held.map((order) => order.id),
  );
  for (const order of held) {
    // Parts and quantities are compared too: a price-list item moved to another merchant changes
    // the list although the agreed version, day and lead do not.
    const same =
      wanted &&
      order.assignmentId === wanted.assignmentId &&
      order.day === wanted.day &&
      order.quoteVersionId === wanted.quoteVersionId &&
      partsKey(heldLines.get(order.id) ?? []) === partsKey(wanted.byMerchant.get(order.merchant) ?? []);
    if (same) {
      kept.add(order.merchant);
      continue;
    }
    const reason: SupplierOrderWithdrawal =
      order.assignmentId !== lead
        ? 'lead_changed'
        : wanted && order.day !== wanted.day
          ? 'day_changed'
          : 'work_changed';
    await withdraw(scope, order, reason, ORDERS, now);
    withdrawn += 1;
  }
  if (!wanted) return { prepared, withdrawn };

  for (const [merchant, lines] of wanted.byMerchant) {
    if (kept.has(merchant)) continue;
    const branches = await scope.tx
      .select()
      .from(merchantBranches)
      .where(
        and(
          eq(merchantBranches.businessId, scope.businessId),
          eq(merchantBranches.merchant, merchant),
          eq(merchantBranches.isActive, true),
        ),
      );
    const branch = nearestBranch(branches, {
      base: wanted.base,
      job: wanted.firstStop.point,
      start: wanted.firstStop.start,
    });
    const orderId = randomUUID();
    await scope.tx.insert(supplierOrders).values({
      id: orderId,
      businessId: scope.businessId,
      jobId,
      assignmentId: wanted.assignmentId,
      quoteVersionId: wanted.quoteVersionId,
      merchant,
      branchId: branch?.id ?? null,
      day: wanted.day,
    });
    await appendEvent(scope, {
      type: 'supplier_order.prepared',
      actor: ORDERS,
      subjectId: orderId,
      payload: {
        merchant,
        quoteVersionId: wanted.quoteVersionId,
        branchId: branch?.id ?? null,
        lines: lines.length,
        costPence: lines.reduce((sum, line) => sum + line.unitCostPence * line.quantity, 0),
        allowancePence: lines.reduce((sum, line) => sum + line.allowancePence, 0),
      },
      idempotencyKey: `supplier_order.prepared:${orderId}`,
      occurredAt: now,
      jobId,
    });
    for (const line of lines) {
      const lineId = randomUUID();
      await scope.tx.insert(supplierOrderLines).values({
        id: lineId,
        businessId: scope.businessId,
        orderId,
        skuId: line.skuId,
        name: line.name,
        supplierItemNumber: line.supplierItemNumber,
        quantity: line.quantity,
        unitCostPence: line.unitCostPence,
        allowancePence: line.allowancePence,
      });
      await appendEvent(scope, {
        type: 'supplier_order.line_added',
        actor: ORDERS,
        subjectId: lineId,
        payload: { orderId, quantity: line.quantity, unitCostPence: line.unitCostPence },
        idempotencyKey: `supplier_order.line_added:${lineId}`,
        occurredAt: now,
        jobId,
      });
    }
    prepared += 1;
  }
  return { prepared, withdrawn };
}

/**
 * Every job that could hold a list, or does: those with a lead before the work starts, and those with
 * a prepared list. One job's failure is returned, never thrown, so it cannot hold up the rest.
 */
export async function sweepSupplierOrders(
  scope: BusinessScope,
  now: Date,
): Promise<{ prepared: number; withdrawn: number; failed: Array<{ jobId: string; error: unknown }> }> {
  const led = await scope.tx
    .selectDistinct({ jobId: assignments.jobId })
    .from(assignments)
    .innerJoin(jobs, and(eq(jobs.businessId, assignments.businessId), eq(jobs.id, assignments.jobId)))
    .where(
      and(
        eq(assignments.businessId, scope.businessId),
        eq(assignments.role, 'lead'),
        isNull(assignments.releasedAt),
        inArray(jobs.stage, [...OPEN_STAGES]),
        isNull(jobs.closedAt),
      ),
    );
  const holding = await scope.tx
    .selectDistinct({ jobId: supplierOrders.jobId })
    .from(supplierOrders)
    .where(and(eq(supplierOrders.businessId, scope.businessId), eq(supplierOrders.state, 'prepared')));
  const result = { prepared: 0, withdrawn: 0, failed: [] as Array<{ jobId: string; error: unknown }> };
  for (const { jobId } of new Map([...led, ...holding].map((row) => [row.jobId, row])).values()) {
    try {
      // A savepoint: one job that cannot be read leaves the others' work whole.
      const done = await scope.tx.transaction((tx) => prepareSupplierOrders({ ...scope, tx }, jobId, now));
      result.prepared += done.prepared;
      result.withdrawn += done.withdrawn;
    } catch (error) {
      result.failed.push({ jobId, error });
    }
  }
  return result;
}

// ---------------------------------------------------------------- what is shown

interface ShownOrder extends OrderRow {
  branch: { name: string; postcode: string; opensAt: string } | null;
}

async function shownOrders(
  scope: BusinessScope,
  jobIds: readonly string[],
  onlyLeadBy?: string,
): Promise<ShownOrder[]> {
  if (!jobIds.length) return [];
  const rows = await scope.tx
    .select({
      order: supplierOrders,
      branchName: merchantBranches.name,
      branchPostcode: merchantBranches.postcode,
      branchOpensAt: merchantBranches.opensAt,
      leadPartyId: assignments.contractorPartyId,
      leadReleasedAt: assignments.releasedAt,
    })
    .from(supplierOrders)
    .innerJoin(
      assignments,
      and(
        eq(assignments.businessId, supplierOrders.businessId),
        eq(assignments.id, supplierOrders.assignmentId),
      ),
    )
    .leftJoin(
      merchantBranches,
      and(
        eq(merchantBranches.businessId, supplierOrders.businessId),
        eq(merchantBranches.id, supplierOrders.branchId),
      ),
    )
    .where(
      and(
        eq(supplierOrders.businessId, scope.businessId),
        inArray(supplierOrders.jobId, [...jobIds]),
        eq(supplierOrders.state, 'prepared'),
      ),
    )
    .orderBy(asc(supplierOrders.day), asc(supplierOrders.merchant));
  return rows
    .filter((row) => !onlyLeadBy || (row.leadPartyId === onlyLeadBy && row.leadReleasedAt === null))
    .map((row) => ({
      ...row.order,
      branch: row.branchName
        ? { name: row.branchName, postcode: row.branchPostcode!, opensAt: row.branchOpensAt! }
        : null,
    }));
}

/**
 * The parts of these jobs by merchant, for the handyman who leads them: the branch, and each item's
 * name, quantity and item number. It selects no cost, so none can reach him.
 */
export async function supplierPartsFor(
  scope: BusinessScope,
  jobIds: readonly string[],
  leadPartyId: string,
): Promise<Map<string, PartsByMerchant[]>> {
  const orders = await shownOrders(scope, jobIds, leadPartyId);
  const out = new Map<string, PartsByMerchant[]>();
  if (!orders.length) return out;
  const lines = await scope.tx
    .select({
      orderId: supplierOrderLines.orderId,
      name: supplierOrderLines.name,
      quantity: supplierOrderLines.quantity,
      itemNumber: supplierOrderLines.supplierItemNumber,
    })
    .from(supplierOrderLines)
    .where(
      and(
        eq(supplierOrderLines.businessId, scope.businessId),
        inArray(
          supplierOrderLines.orderId,
          orders.map((order) => order.id),
        ),
      ),
    )
    .orderBy(asc(supplierOrderLines.name), asc(supplierOrderLines.id));
  for (const order of orders) {
    const items = lines.filter((line) => line.orderId === order.id).map(({ orderId: _, ...item }) => item);
    if (!items.length) continue;
    const held = out.get(order.jobId) ?? [];
    held.push({
      merchant: order.merchant,
      merchantName: MATERIAL_SUPPLIER_NAMES[order.merchant],
      day: order.day,
      branch: order.branch,
      items,
    });
    out.set(order.jobId, held);
  }
  return out;
}

/** Ben's job page: each prepared list with its cost before VAT, the quote's allowance, and the gap. */
export async function supplierCostingOf(
  scope: BusinessScope,
  jobId: string,
): Promise<DeskSupplierOrders | undefined> {
  const orders = await shownOrders(scope, [jobId]);
  if (!orders.length) return undefined;
  const lines = await scope.tx
    .select()
    .from(supplierOrderLines)
    .where(
      and(
        eq(supplierOrderLines.businessId, scope.businessId),
        inArray(
          supplierOrderLines.orderId,
          orders.map((order) => order.id),
        ),
      ),
    )
    .orderBy(asc(supplierOrderLines.name), asc(supplierOrderLines.id));
  const shown: DeskSupplierOrder[] = orders.map((order) => {
    const mine = lines
      .filter((line) => line.orderId === order.id)
      .map((line) => ({
        name: line.name,
        quantity: line.quantity,
        itemNumber: line.supplierItemNumber,
        unitCostPence: line.unitCostPence,
        costPence: line.unitCostPence * line.quantity,
        allowancePence: line.allowancePence,
      }));
    const costPence = mine.reduce((sum, line) => sum + line.costPence, 0);
    const allowancePence = mine.reduce((sum, line) => sum + line.allowancePence, 0);
    return {
      id: order.id,
      merchant: order.merchant,
      merchantName: MATERIAL_SUPPLIER_NAMES[order.merchant],
      day: order.day,
      state: order.state,
      branch: order.branch,
      lines: mine,
      costPence,
      allowancePence,
      gapPence: costPence - allowancePence,
    };
  });
  const costPence = shown.reduce((sum, order) => sum + order.costPence, 0);
  const allowancePence = shown.reduce((sum, order) => sum + order.allowancePence, 0);
  return { orders: shown, costPence, allowancePence, gapPence: costPence - allowancePence };
}

// ---------------------------------------------------------------- Ben's branches

export class MerchantBranchError extends Error {
  constructor(readonly refusal: 'not_found' | 'duplicate') {
    super(refusal);
  }
}

const branchView = (row: typeof merchantBranches.$inferSelect): MerchantBranchView => ({
  id: row.id,
  merchant: row.merchant,
  merchantName: MATERIAL_SUPPLIER_NAMES[row.merchant],
  name: row.name,
  postcode: row.postcode,
  latitude: row.latitude,
  longitude: row.longitude,
  opensAt: row.opensAt,
  active: row.isActive,
});

export async function listMerchantBranches(scope: BusinessScope): Promise<MerchantBranchView[]> {
  const rows = await scope.tx
    .select()
    .from(merchantBranches)
    .where(eq(merchantBranches.businessId, scope.businessId))
    .orderBy(asc(merchantBranches.merchant), asc(merchantBranches.name));
  return rows.map(branchView);
}

/** Add a branch, or change one's name, place, opening time or whether it counts. Lists already made stand. */
export async function saveMerchantBranch(
  scope: BusinessScope,
  input: Omit<MerchantBranchSave, 'point'> & { point: LatLng },
  by: Actor,
  now: Date,
): Promise<MerchantBranchView> {
  const values = {
    merchant: input.merchant,
    name: input.name.trim(),
    postcode: input.postcode.trim().toUpperCase(),
    latitude: input.point.latitude,
    longitude: input.point.longitude,
    opensAt: input.opensAt,
    isActive: input.active,
  };
  const twin = await scope.tx
    .select({ id: merchantBranches.id })
    .from(merchantBranches)
    .where(
      and(
        eq(merchantBranches.businessId, scope.businessId),
        eq(merchantBranches.merchant, values.merchant),
        eq(merchantBranches.name, values.name),
      ),
    );
  if (twin.some((row) => row.id !== input.id)) throw new MerchantBranchError('duplicate');
  if (!input.id) {
    const id = randomUUID();
    await scope.tx.insert(merchantBranches).values({ id, businessId: scope.businessId, ...values });
    await appendEvent(scope, {
      type: 'merchant_branch.added',
      actor: by,
      subjectId: id,
      payload: { merchant: values.merchant },
      idempotencyKey: `merchant_branch.added:${id}`,
      occurredAt: now,
    });
    return (await listMerchantBranches(scope)).find((branch) => branch.id === id)!;
  }
  const [changed] = await scope.tx
    .update(merchantBranches)
    .set(values)
    .where(and(eq(merchantBranches.businessId, scope.businessId), eq(merchantBranches.id, input.id)))
    .returning({ id: merchantBranches.id });
  if (!changed) throw new MerchantBranchError('not_found');
  await appendEvent(scope, {
    type: 'merchant_branch.changed',
    actor: by,
    subjectId: input.id,
    payload: { merchant: values.merchant, active: values.isActive },
    idempotencyKey: `merchant_branch.changed:${input.id}:${now.getTime()}`,
    occurredAt: now,
  });
  return (await listMerchantBranches(scope)).find((branch) => branch.id === input.id)!;
}
