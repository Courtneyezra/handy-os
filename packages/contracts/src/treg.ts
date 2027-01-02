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
 * `reserved` is about to be sent or is in flight, and holds its ceiling in the month's spend; `ok` was
 * answered and holds treg's own charge; `capped` was not sent; `refused` was turned away by treg for a reason
 * only a person can fix; `failed` was a failure treg answered, or a connection proven never to have been made
 * (held at the charge its answer named, none for a connection that was never made), and may be tried again;
 * `held` may have been sent and billed with no answer read, so it holds its ceiling for the month it was sent
 * and is never sent again by itself.
 */
export const TREG_OUTCOMES = ['reserved', 'ok', 'capped', 'refused', 'failed', 'held'] as const;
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

/** Why treg calls stopped, as the founder's panel tells it once: the monthly cap, a refusal only a person can mend, or a call whose answer was lost. */
export const TregStop = z.strictObject({
  at: z.iso.datetime(),
  reason: z.enum(['cap', 'refused', 'uncertain']),
  refusal: z.enum(TREG_REFUSALS).nullable(),
  /** Some calls of the same job and week had been answered before it stopped, so the run was cut short, not skipped. */
  partial: z.boolean(),
  /** The records this line tells; the panel sends them back once it has shown the line, and only then are they marked told. */
  ids: z.array(z.uuid()).min(1),
});
export type TregStop = z.infer<typeof TregStop>;

export const TregStopsShown = z.strictObject({ ids: z.array(z.uuid()).min(1).max(200) });
export type TregStopsShown = z.infer<typeof TregStopsShown>;
