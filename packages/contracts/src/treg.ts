/**
 * treg (treg.to), the pay-per-call tool service the growth skill's reads go through (HAO-2130, part
 * treg-caller). Every call the worker makes to it is one row of `treg_calls` under one monthly cap.
 * Pure: the caller is @handy-os/orchestration's `treg.ts`.
 */
import { z } from 'zod';

/** The most a month of treg calls may cost unless the founder's setting says otherwise, in US dollars. */
export const TREG_DEFAULT_CAP_USD = 5;
/** The founder's cap stays between these, in US dollars; 0 stops every call. */
export const TREG_CAP_MIN_USD = 0;
export const TREG_CAP_MAX_USD = 50;
export const TregCapUsd = z.number().min(TREG_CAP_MIN_USD).max(TREG_CAP_MAX_USD);

/**
 * `reserved` is sent or about to be, and holds its ceiling in the month's spend until the answer tells the
 * real charge (a call whose answer was lost stays reserved, as it may have been billed); `ok` was answered;
 * `capped` was not sent; `refused` was turned away by treg for a reason only a person can fix; `failed` was
 * treg's or the provider's failure.
 */
export const TREG_OUTCOMES = ['reserved', 'ok', 'capped', 'refused', 'failed'] as const;
export type TregOutcome = (typeof TREG_OUTCOMES)[number];

/** The refusals treg gives that a retry cannot mend: a wrong key, no money, a ceiling, a spend limit. */
export const TREG_REFUSALS = [
  'unauthorized',
  'insufficient_balance',
  'route_max_cost',
  'funds_required',
  'member_spend_cap_reached',
] as const;
export type TregRefusal = (typeof TREG_REFUSALS)[number];

/** Why treg calls stopped, as the founder's panel tells it once. */
export const TregStop = z.strictObject({
  at: z.iso.datetime(),
  reason: z.enum(['cap', 'refused']),
  refusal: z.enum(TREG_REFUSALS).nullable(),
  /** Some calls of the same job and week had been sent before it stopped, so the run was cut short, not skipped. */
  partial: z.boolean(),
});
export type TregStop = z.infer<typeof TregStop>;
