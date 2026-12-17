/**
 * A job's parts by merchant. The handyman is shown which branch to call at and what to ask for, by
 * name, quantity and the merchant's item number: never a cost, price or margin. Ben's job page adds
 * the cost before VAT beside what the quote allowed, and the gap. Nothing here issues, buys or posts.
 *
 * Imports only from ./vocabulary and zod.
 */
import { z } from 'zod';
import { MATERIAL_SUPPLIERS, SUPPLIER_ORDER_STATES } from './vocabulary';

const id = z.uuid();
const day = z.iso.date();
const pence = z.number().int().nonnegative();
const clock = z.string().regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/);

/** A merchant's branch as the handyman is told it. */
export const PartsBranch = z.object({ name: z.string(), postcode: z.string(), opensAt: clock });
export type PartsBranch = z.infer<typeof PartsBranch>;

/** What he asks for at the counter: no cost. */
export const PartsItem = z.object({
  name: z.string(),
  quantity: z.number().int().min(1),
  itemNumber: z.string(),
});
export type PartsItem = z.infer<typeof PartsItem>;

/** One merchant's part of a job, for the day he collects it. `branch` is null while none is open by his start. */
export const PartsByMerchant = z.object({
  merchant: z.enum(MATERIAL_SUPPLIERS),
  merchantName: z.string(),
  day,
  branch: PartsBranch.nullable(),
  items: z.array(PartsItem).min(1),
});
export type PartsByMerchant = z.infer<typeof PartsByMerchant>;

export const DeskSupplierLine = PartsItem.extend({
  unitCostPence: pence,
  costPence: pence,
  allowancePence: pence,
});

export const DeskSupplierOrder = z.object({
  id,
  merchant: z.enum(MATERIAL_SUPPLIERS),
  merchantName: z.string(),
  day,
  state: z.enum(SUPPLIER_ORDER_STATES),
  branch: PartsBranch.nullable(),
  lines: z.array(DeskSupplierLine),
  /** Before VAT. */
  costPence: pence,
  /** What the quote allowed for the same parts, before VAT. */
  allowancePence: pence,
  /** Cost less allowance: positive is over. A gap never reprices the job. */
  gapPence: z.number().int(),
});
export type DeskSupplierOrder = z.infer<typeof DeskSupplierOrder>;

/** Ben's job page: the prepared orders with their cost, the quote's allowance and the gap. */
export const DeskSupplierOrders = z.object({
  orders: z.array(DeskSupplierOrder),
  costPence: pence,
  allowancePence: pence,
  gapPence: z.number().int(),
});
export type DeskSupplierOrders = z.infer<typeof DeskSupplierOrders>;

export const MerchantBranchView = z.object({
  id,
  merchant: z.enum(MATERIAL_SUPPLIERS),
  merchantName: z.string(),
  name: z.string(),
  postcode: z.string(),
  latitude: z.number(),
  longitude: z.number(),
  opensAt: clock,
  active: z.boolean(),
});
export type MerchantBranchView = z.infer<typeof MerchantBranchView>;

export const MerchantBranchesView = z.object({ branches: z.array(MerchantBranchView) });
export type MerchantBranchesView = z.infer<typeof MerchantBranchesView>;

/** Ben adds a branch (no `id`) or changes one. With no `point`, its postcode district places it. */
export const MerchantBranchSave = z.object({
  id: id.optional(),
  merchant: z.enum(MATERIAL_SUPPLIERS),
  name: z.string().trim().min(1).max(80),
  postcode: z.string().trim().min(2).max(10),
  point: z
    .object({ latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180) })
    .optional(),
  opensAt: clock,
  active: z.boolean(),
});
export type MerchantBranchSave = z.infer<typeof MerchantBranchSave>;
