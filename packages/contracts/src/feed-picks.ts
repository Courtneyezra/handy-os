/**
 * What a handyman sees and can do about a job on the Feed under the customer-picks model: the `picks`
 * block of a post.
 *
 * STAND-IN, written to `picks-claims-interface.md` (draft 1). `picks-claims` owns the real schema
 * (`api-picks.ts`) and its routes; this is replaced by it when it merges. `soonest` is not in draft 1:
 * it was asked for, because the offer form shows and posts his soonest diary day.
 *
 * Imports only zod.
 */
import { z } from 'zod';

const pence = z.number().int().nonnegative();
const day = z.iso.date();
const slot = z.enum(['am', 'pm', 'day']);
const at = z.iso.datetime();

/** The one word a handyman is told about why he won or lost. */
export const PICK_OUTCOMES = ['won', 'sooner_date', 'price', 'rating', 'lapsed'] as const;
export type PickOutcome = (typeof PICK_OUTCOMES)[number];

export const FEED_PICK_STATES = [
  'open',
  'put_forward',
  'claimable',
  'claimed',
  'won',
  'not_picked',
  'lapsed',
  'taken',
  'unavailable',
] as const;

export const FeedPicks = z.object({
  jobId: z.string(),
  state: z.enum(FEED_PICK_STATES),
  /** What he can press: claim, put forward, or nothing. */
  action: z.enum(['claim', 'offer', 'none']),
  why: z
    .enum(['not_eligible', 'barred', 'taken', 'offers_full', 'already_offered', 'closed', 'held_by_you'])
    .nullable(),
  /** A dropped claim reposted. */
  urgent: z.boolean(),
  handyPricePence: pence,
  handyPayPence: pence,
  day: day.nullable(),
  slot: slot.nullable(),
  band: z.object({ minPence: pence, maxPence: pence }),
  extras: z.array(z.string()),
  /** His soonest free day and part of day, from his diary. Null when it cannot take the job. */
  soonest: z.object({ day, slot }).nullable().optional(),
  offersCloseAt: at.nullable(),
  offersStanding: z.number().int().nonnegative(),
  yourOffer: z
    .object({
      offerId: z.string(),
      pricePence: pence,
      payPence: pence,
      day,
      slot,
      extra: z.string(),
      expiresAt: at,
      status: z.enum(['standing', 'won', 'not_picked', 'lapsed']),
      outcome: z.enum(PICK_OUTCOMES).nullable(),
      wonBy: z.string().nullable(),
      slotHeld: z.boolean(),
    })
    .nullable(),
  yourClaim: z.object({ day, slot, dropBars: z.boolean() }).nullable(),
  barredUntil: at.nullable(),
});
export type FeedPicks = z.infer<typeof FeedPicks>;
