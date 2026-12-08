/**
 * Prices that follow the customer (HAO-611 piece 12; the captain chose "contextual, no fixed cap").
 *
 * A price moves by a factor, in basis points of labour, chosen for the customer's cell. A cell is
 * built from three readings only: whose property the job is in, whether the customer said they are
 * comparing or watching cost, and whether they have booked with Handy before. Urgency, protected
 * characteristics, anything standing in for them and an area's demographics are never inputs.
 *
 * There is no fixed cap on how far a factor may go. The measuring agent starts with a small reach
 * and widens it by one step only when a week of bookings proves the move that reached the edge.
 * The setting is off until the founder switches it on, and the founder can only do that by saying
 * the privacy notice's price paragraph, which the page prints while it is on, is signed off.
 */
import { z } from 'zod';
import { MEASURING_AGENT_GROUPS, type MeasuringAgentGroup } from './measuring-agent';

export const CUSTOMER_PRICE_MODES = ['off', 'apply'] as const;
export type CustomerPriceMode = (typeof CUSTOMER_PRICE_MODES)[number];

/** One step of the agent: a factor moves, and the reach widens, by this much at a time. */
export const CUSTOMER_PRICE_STEP_BPS = 100;
/** The reach a factor starts within: 2% of labour either way. */
export const CUSTOMER_PRICE_START_REACH_BPS = 200;

/** `property:leaning:history`, such as `landlord:price_led:returning`. */
export const CUSTOMER_PRICE_CELLS = MEASURING_AGENT_GROUPS.flatMap((group) =>
  (['price_led', 'other'] as const).flatMap((leaning) =>
    (['returning', 'new'] as const).map((history) => `${group}:${leaning}:${history}` as const),
  ),
);
export type CustomerPriceCell = (typeof CUSTOMER_PRICE_CELLS)[number];

export const customerPriceCell = (
  property: MeasuringAgentGroup,
  priceLed: boolean,
  returning: boolean,
): CustomerPriceCell => `${property}:${priceLed ? 'price_led' : 'other'}:${returning ? 'returning' : 'new'}`;

const Bps = z.number().int();
const Cell = z.enum(CUSTOMER_PRICE_CELLS as [CustomerPriceCell, ...CustomerPriceCell[]]);

const Arm = z.strictObject({
  bps: Bps,
  opened: z.number().int().nonnegative(),
  booked: z.number().int().nonnegative(),
  revenuePence: z.number().int().nonnegative(),
});
export const CUSTOMER_PRICE_OUTCOMES = ['moved', 'widened', 'unchanged', 'too_little_data'] as const;

export const CustomerPriceReport = z.strictObject({
  at: z.iso.datetime(),
  runOn: z.iso.date().optional(),
  from: z.iso.date(),
  to: z.iso.date(),
  reachFrom: Bps,
  reachTo: Bps,
  cells: z.array(
    z.strictObject({
      cell: Cell,
      outcome: z.enum(CUSTOMER_PRICE_OUTCOMES),
      from: Bps,
      to: Bps,
      /** What each price offered in the cell earned per opened link, as counts. */
      arms: z.array(Arm),
    }),
  ),
});
export type CustomerPriceReport = z.infer<typeof CustomerPriceReport>;

export const CustomerPriceConfig = z.strictObject({
  mode: z.enum(CUSTOMER_PRICE_MODES),
  /** The founder's word that the price paragraph's wording is signed off. `apply` cannot be set without it. */
  noticeLive: z.boolean(),
  /** The agent leaves the factors where they are while locked. */
  locked: z.boolean(),
  /** How far, either way, a factor may reach now. It widens only as bookings prove it. */
  reachBps: z.number().int().min(0),
  /** The centre of each cell's factor, in basis points of labour. A cell with none is at zero. */
  centres: z.partialRecord(Cell, Bps),
  report: CustomerPriceReport.nullable(),
});
export type CustomerPriceConfig = z.infer<typeof CustomerPriceConfig>;

export const DEFAULT_CUSTOMER_PRICE: CustomerPriceConfig = {
  mode: 'off',
  noticeLive: false,
  locked: false,
  reachBps: CUSTOMER_PRICE_START_REACH_BPS,
  centres: {},
  report: null,
};

/** The actor the weekly run writes as. */
export const CUSTOMER_PRICE_AGENT_NAME = 'customer_price';

export const CustomerPriceEdit = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('mode'), mode: z.enum(CUSTOMER_PRICE_MODES), noticeLive: z.boolean() }),
  z.strictObject({ action: z.enum(['lock', 'unlock', 'undo']) }),
]);
export type CustomerPriceEdit = z.infer<typeof CustomerPriceEdit>;

export const CustomerPriceView = z.strictObject({
  mode: z.enum(CUSTOMER_PRICE_MODES),
  noticeLive: z.boolean(),
  locked: z.boolean(),
  reachBps: z.number().int(),
  centres: z.partialRecord(Cell, Bps),
  canUndo: z.boolean(),
  /** Newest first: who wrote each version, why, and what that run read. */
  log: z.array(
    z.strictObject({
      version: z.number().int().positive(),
      at: z.iso.datetime(),
      by: z.enum(['agent', 'founder']),
      reason: z.string().nullable(),
      report: CustomerPriceReport.nullable(),
    }),
  ),
});
export type CustomerPriceView = z.infer<typeof CustomerPriceView>;
