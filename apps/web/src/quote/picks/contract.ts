/**
 * What the quote page reads and sends for the customer-picks model.
 *
 * This is the page's reading of the contract `picks-claims` owns (`picks-claims-interface.md`, in the
 * shared notes) and of the range and the instant-price verdict `picks-pricing` owns. Until those land
 * in `@handy-os/contracts` the shapes live here, and the e2e fixture server serves them. When they
 * land, delete this file and import the contract's own: nothing else on the page should need to move.
 */
import { z } from 'zod';

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const pence = z.number().int().nonnegative();

const contractSlot = z.enum(['am', 'pm', 'day']);

/** One handyman's standing offer, as the API answers it (`QuotePicksView.offers`). */
const ApiOffer = z.object({
  offerId: z.string().min(1),
  handyman: z.object({
    firstName: z.string().min(1),
    photoUrl: z.url({ protocol: /^https?$/ }).nullable(),
    /** Null when new to Handy. */
    rating: z.number().min(0).max(5).nullable(),
    newToHandy: z.boolean(),
    /** Not in the draft contract yet: asked of picks-claims. The card shows them when they are. */
    jobsDone: z.number().int().nonnegative().nullish(),
    distanceMiles: z.number().nonnegative().nullish(),
  }),
  /** His price: what Handy charges for him. */
  totalPence: pence,
  depositPence: pence,
  /** The one day his offer holds in his diary. */
  day,
  slot: contractSlot,
  freeExtra: z.string().min(1),
  expiresAt: z.iso.datetime(),
});

/** What the page works with: an offer, in the shape the cards read. */
export interface PickOffer {
  id: string;
  firstName: string;
  photoUrl: string | null;
  rating: number | null;
  newToHandy: boolean;
  jobsDone: number | null;
  distanceMiles: number | null;
  pricePence: number;
  depositPence: number;
  /** His days, soonest first. An offer holds one. */
  days: { day: string; slots: ('am' | 'pm' | 'full_day')[] }[];
  freeExtra: string;
}

const toOffer = (o: z.infer<typeof ApiOffer>): PickOffer => ({
  id: o.offerId,
  firstName: o.handyman.firstName,
  photoUrl: o.handyman.photoUrl,
  rating: o.handyman.newToHandy ? null : o.handyman.rating,
  newToHandy: o.handyman.newToHandy,
  jobsDone: o.handyman.jobsDone ?? null,
  distanceMiles: o.handyman.distanceMiles ?? null,
  pricePence: o.totalPence,
  depositPence: o.depositPence,
  days: [{ day: o.day, slots: [o.slot === 'day' ? 'full_day' : o.slot] }],
  freeExtra: o.freeExtra,
});

/** `QuotePicksView`, read into what the page shows. */
export const PicksView = z
  .object({
    mode: z.enum(['instant', 'guide']),
    instant: z.object({ totalPence: pence, depositPence: pence }).passthrough().nullable(),
    guide: z.object({ lowPence: pence, highPence: pence }).nullable(),
    offers: z.array(ApiOffer).max(3),
    offersCloseAt: z.iso.datetime(),
    pricesComing: z.boolean(),
    booked: z.unknown().optional(),
    /** The jobs on the visit, when the API names them; otherwise the quote's own lines. */
    jobs: z.array(z.string()).optional(),
  })
  .transform((v) => ({
    mode: v.mode,
    jobs: v.jobs ?? [],
    instant:
      v.mode === 'instant' && v.instant
        ? { pricePence: v.instant.totalPence, depositPence: v.instant.depositPence }
        : null,
    guide: v.guide,
    offers: v.offers.map(toOffer),
    windowEndsAt: v.offersCloseAt as string | null,
    pricesComing: v.pricesComing,
  }));
export type PicksView = z.output<typeof PicksView>;

/** Booking a named offer: his held day is confirmed by the payment, so only how to pay is sent. */
export interface PickBookRequest {
  offerId: string;
  paymentOption?: 'deposit_then_balance' | 'pay_in_full';
}

export const PickBooked = z.object({ payUrl: z.string().min(1) });
export type PickBooked = z.infer<typeof PickBooked>;

/** The offers in the order the page shows them: soonest date first, then the lower price. */
export function inShownOrder(offers: readonly PickOffer[]): PickOffer[] {
  return [...offers]
    .sort(
      (a, b) =>
        a.days[0]!.day.localeCompare(b.days[0]!.day) ||
        a.pricePence - b.pricePence ||
        a.id.localeCompare(b.id),
    )
    .slice(0, 3);
}
