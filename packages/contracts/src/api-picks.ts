/**
 * Customer picks: Handy's price, booked on the price page, what the Feed shows of a job, and what the
 * desk sees.
 *
 * Handy's price is the only price (December 2026). Paying for a booking at it books it to the
 * handyman whose diary holds the day, who has a set time to hand it back; a paid job up to claim on
 * the Feed goes to the first eligible handyman to claim it. A job not yet booked asks nothing of him.
 *
 * Nothing here shows a handyman the customer's name, street or words; nothing shows the customer a
 * handyman's surname or contact.
 *
 * The Feed's routes are in `FEED_ROUTES` (./api-feed); the price page's are `PICKS_QUOTE_PAGE_ROUTES`. Imports only from
 * ./vocabulary, ./money, ./customer-picture and zod.
 */
import { z } from 'zod';
import { ARRIVAL_WINDOW_STARTS } from './arrival';
import { ServiceOptionSet } from './customer-picture';
import { PartsByMerchant } from './api-parts';
import { PAYMENT_OPTIONS } from './money';
import { DIARY_SLOTS, FLEX_TIERS } from './vocabulary';

const id = z.uuid();
const at = z.iso.datetime();
const day = z.iso.date();
const slot = z.enum(DIARY_SLOTS);
const pence = z.number().int().nonnegative();

/**
 * What a handyman sees a job as, on the Feed:
 *
 *   open         not booked yet: nothing for him to do
 *   claimable    paid at Handy's price: the first eligible handyman to claim it, or for a flexible
 *                booking to pick its day, gets it
 *   claimed      he holds it, from a claim or booked straight to him
 *   taken        someone else holds it, or it is Ben's now
 *   unavailable  he may not claim it (`why`)
 */
export const PICKS_FEED_STATES = ['open', 'claimable', 'claimed', 'taken', 'unavailable'] as const;
export type PicksFeedState = (typeof PICKS_FEED_STATES)[number];

/** Why he cannot claim. */
export const PICKS_UNAVAILABLE_WHY = [
  'not_eligible',
  'barred',
  'taken',
  'closed',
  'held_by_you',
  /** A flexible job none of whose days he could take it on. */
  'no_day',
] as const;

/** Why a handyman may not take a job, in the order the eligibility rule checks. */
export const PICKS_NOT_ELIGIBLE = ['not_approved', 'not_insured', 'trade', 'accreditation', 'area'] as const;
export const PicksNotEligible = z.object({
  reason: z.enum(PICKS_NOT_ELIGIBLE),
  trades: z.array(z.string()),
});
export type PicksNotEligible = z.infer<typeof PicksNotEligible>;

/**
 * Why a handyman's claim or drop was refused (409 or 422, `{ error }`):
 *
 *   not_eligible     not approved by Ben, not insured, not his trade, or too far
 *   barred           he dropped a job inside 48 hours of it: a week without claiming
 *   taken            someone holds it
 *   day_unavailable  his diary cannot take the job that day
 *   closed           the job is not up to claim
 *   not_yours        a drop of a job he does not hold
 *   finished         a drop of a job he has marked complete: putting it right stays his
 *   asked_today      the customer has already been asked about an earlier time today
 *   outside_hours    customers are asked about an earlier time only in the day
 */
export const PICKS_HANDYMAN_REFUSALS = [
  'not_eligible',
  'barred',
  'taken',
  'day_unavailable',
  'closed',
  'not_yours',
  'finished',
  'asked_today',
  'outside_hours',
] as const;
export type PicksHandymanRefusal = (typeof PICKS_HANDYMAN_REFUSALS)[number];

/**
 * A material on a job, as a handyman sees it: at cost, never at what the customer pays. A
 * price-list item has a `ref`; an allowance (an estimate for a part the list does not hold) has
 * none and is named.
 */
export const PicksMaterialItem = z.object({
  ref: z.string().nullable(),
  name: z.string(),
  quantity: z.number().int().positive(),
  /** What one costs, before the mark-up. */
  unitCostPence: pence,
  /** An allowance: an estimate he confirms with the real part. */
  estimate: z.boolean(),
  /** The customer supplies it: nothing is charged for it and he does not buy it. */
  customerSupplies: z.boolean(),
});
export type PicksMaterialItem = z.infer<typeof PicksMaterialItem>;

/** The materials a job allows for, line by line, at cost. */
export const PicksMaterials = z.object({
  lines: z.array(
    z.object({
      lineKey: z.string(),
      description: z.string(),
      /** What the line's materials cost, leaving out what the customer supplies. */
      costPence: pence,
      items: z.array(PicksMaterialItem),
    }),
  ),
  /** What the job's materials cost in all: what he is repaid by receipt with no check. */
  costPence: pence,
});
export type PicksMaterials = z.infer<typeof PicksMaterials>;

/** The price list searched for a material to add to extra work. Costs are trade cost, never a customer price. */
export const FeedMaterialSearchView = z.object({
  items: z.array(z.object({ ref: z.string(), name: z.string(), unit: z.string(), unitCostPence: pence })),
});
export type FeedMaterialSearchView = z.infer<typeof FeedMaterialSearchView>;

/** The picks block on a job's Feed post. Null on a post with nothing for him to claim or hold. */
export const FeedPicksView = z.object({
  jobId: id,
  state: z.enum(PICKS_FEED_STATES),
  /**
   * `pick`: a flexible job he may take on a day of his choosing (`flexible`). `hand_back`: a payment
   * has just booked him the job, and he may still hand it back with no bar.
   */
  action: z.enum(['claim', 'pick', 'hand_back', 'none']),
  why: z.enum(PICKS_UNAVAILABLE_WHY).nullable(),
  /**
   * When `why` is `not_eligible`: what is in his way, so his Feed can say so. `trades` are the job's
   * trades he is not matched on, for `trade`. Absent or null otherwise.
   */
  notEligible: PicksNotEligible.nullable().optional(),
  /** A dropped claim put back up: show it as urgent. */
  urgent: z.boolean(),
  /** A job to claim, or held from a claim, that the customer paid for as Priority. */
  priority: z.boolean(),
  /**
   * His pay at Handy's price (the usual pay share): what a paid job pays him if he claims it. Never
   * the price the customer pays (the founder's decision, 21 Nov 2026).
   */
  handyPayPence: pence,
  /**
   * The customer's booked day on a job to claim, or that he holds; null while it is not booked, and
   * on a flexible job nobody has taken, which has no day to show yet: its held place is not one.
   */
  day: day.nullable(),
  slot: slot.nullable(),
  /**
   * A flexible job up for grabs, as this handyman may take it: the last day it is to be done by, and
   * the days that fit his diary, those near his other work first. Null on any other post.
   */
  flexible: z
    .object({
      through: day,
      days: z.array(
        z.object({
          day,
          slot,
          /** He has other work that day near this job. */
          near: z.boolean(),
          /** He had the day closed: taking it opens it. */
          closed: z.boolean(),
        }),
      ),
    })
    .nullable(),
  /** The materials the job allows for, at cost: what he buys and is repaid for by receipt. */
  materials: PicksMaterials,
  yourClaim: z
    .object({
      day,
      slot,
      /** Dropping now, or once his time to hand back has passed, bars him from claiming for a week. */
      dropBars: z.boolean(),
      /** A payment booked him the job: until then he hands it back with no bar. Null for a claim of his. */
      handBackUntil: at.nullable(),
      /** Where to collect the parts, by merchant: never a cost. Absent until they are listed. */
      parts: z.array(PartsByMerchant).optional(),
    })
    .nullable(),
  /** He is barred from claiming until then. Null when he is free to. */
  barredUntil: at.nullable(),
  /**
   * Short-notice gaps on a flexible job, his to offer it: the free times of his that start soon, best
   * first, or the one he has asked about and when the customer must answer by. Null or absent with
   * neither.
   */
  gap: z
    .object({
      times: z.array(z.object({ day, slot, near: z.boolean() })),
      asked: z.object({ day, slot, answerBy: at }).nullable(),
    })
    .nullable()
    .optional(),
});
export type FeedPicksView = z.infer<typeof FeedPicksView>;

/** The jobs he has claimed, newest first: what the Feed's own list of his shows. */
export const FeedMineView = z.object({
  barredUntil: at.nullable(),
  items: z.array(
    z.object({ postId: id, title: z.string(), district: z.string().nullable(), picks: FeedPicksView }),
  ),
});
export type FeedMineView = z.infer<typeof FeedMineView>;

// ---------------------------------------------------------------- the customer's price page

export const QuotePicksView = z.object({
  /**
   * A person approved this price (a handyman with the job, or Ben), or a handyman already holds the job:
   * the page is the ordinary quote page, and none of the rest of this view is for showing.
   */
  held: z.boolean(),
  /** instant: Handy's price bookable now as the first available handyman. guide: the range, with nothing to book yet. */
  mode: z.enum(['instant', 'guide']),
  instant: z
    .object({
      /** What the customer pays booking it now: Handy's price, with the fast-track premium where it is sold fast-track. */
      totalPence: pence,
      depositPence: pence,
      /**
       * Fast-track (the founder's decision of 22 Nov 2026): the premium inside `totalPence`, which the
       * checkout charges as its own line. Null when the job is not sold fast-track.
       */
      fastTrack: z.object({ premiumPence: pence }).nullable(),
      /**
       * Handy AI always bookable (the founder's decision of 22 Nov 2026): the quote agent was unsure
       * of the scope, so the job is checked
       * against her photos before a handyman goes. False on a confident scope, sold at Handy's price.
       */
      checkFirst: z.boolean(),
      /** The days an eligible handyman could start it, soonest first. */
      days: z.array(z.object({ day, slots: z.array(slot).min(1) })),
      /**
       * Priority: a faster Handy's price, done by `through` with no day picked. What booking it so
       * charges on the lines she keeps, `premiumPence` of it the Priority premium. Null while no
       * eligible handyman has an open day by then, or the quote offers no Priority.
       */
      priority: z
        .object({ totalPence: pence, depositPence: pence, premiumPence: pence, through: day })
        .nullable(),
      /**
       * Today: the parts of today an eligible handyman can still reach and finish the work in,
       * booked as Priority at its charge (`premiumPence` of it the premium) with today and the part
       * named. Null or absent while nobody can, or the quote offers no Priority.
       */
      today: z
        .object({
          day,
          slots: z.array(slot).min(1),
          totalPence: pence,
          depositPence: pence,
          premiumPence: pence,
        })
        .nullable()
        .optional(),
      /**
       * Flexible ("Let us pick"): a lower price with no day picked, done by `through`. What booking it
       * so charges on the lines she keeps, and the days she may cross out. Null while no eligible
       * handyman has a place to hold, the saving is refused, or the quote offers none.
       */
      flexible: z
        .object({ totalPence: pence, depositPence: pence, through: day, days: z.array(day) })
        .nullable(),
    })
    .nullable(),
  guide: z.object({ lowPence: pence, highPence: pence }).nullable(),
  booked: z
    .object({
      /** `offer`: booked on a handyman's own price, before those were retired. */
      kind: z.enum(['instant', 'offer']),
      /** Null on a flexible booking nobody has taken: `doneBy` is what she is told. */
      day: day.nullable(),
      slot: slot.nullable(),
      /** The last day a flexible booking waiting for its day will be done by; null on any other. */
      doneBy: day.nullable(),
      /** Booked as Priority with no day picked: `day` is the one held for it, inside its promise. */
      priority: z.boolean(),
      /** Null on an instant booking no handyman holds. */
      handyman: z.object({ firstName: z.string() }).nullable(),
    })
    .nullable(),
  /**
   * An earlier time a handyman has offered a flexible booking, waiting for an answer until
   * `answerBy`. Nothing changes unless it is taken. Null or absent with none. Shown whether or not
   * the page is `held`.
   */
  earlier: z
    .object({ offerId: id, handymanFirstName: z.string(), day, slot, answerBy: at })
    .nullable()
    .optional(),
});
export type QuotePicksView = z.infer<typeof QuotePicksView>;

/** The tenant a landlord names at checkout when the home has none on record: see `QuoteCheckoutRequest`. */
export const TenantAtHome = z.strictObject({
  firstName: z.string().trim().min(1).max(60),
  mobile: z.string().trim().min(6).max(30),
});
export type TenantAtHome = z.infer<typeof TenantAtHome>;

/**
 * Book Handy's price as the first available handyman. The customer's quote page abilities stay: the
 * lines she declines (`declined`, by line key) are not charged or done, and a date tier she picks
 * (`tier`, with `days` for one that offers up to some days) is priced and taken as on any checkout.
 * A day and a part of the day, or a tier. Priority and Relax ("Let us pick") name no day: one sent is
 * refused, except today and its part with Priority, as the view's `today` offers them. Priority
 * otherwise holds the first open one inside its promise; Relax is the flexible booking, and
 * `notDays` are the days she crossed out.
 */
export const QuoteBookInstantRequest = z
  .strictObject({
    day: day.optional(),
    slot: slot.optional(),
    paymentOption: z.enum(PAYMENT_OPTIONS),
    tier: z.enum(FLEX_TIERS).optional(),
    days: z.array(day).min(1).max(14).optional(),
    notDays: z.array(day).max(14).optional(),
    declined: z.array(z.string().min(1).max(80)).max(50).optional(),
    /** The customer ticked the early-start request: Priority is booked only with it. */
    startWithinCancellationPeriod: z.literal(true).optional(),
    /** The extras she added: charged as lines of the booking, none until she asks. */
    options: ServiceOptionSet.optional(),
    /** The two hours picked for the arrival window extra: see `QuoteCheckoutRequest`. */
    arrivalWindow: z.enum(ARRIVAL_WINDOW_STARTS).optional(),
    /** The tenant a landlord names with the day picker extra when none is on record. */
    tenant: TenantAtHome.optional(),
    /** The gift the customer picked: one of the page's `welcomeGift.options`, by id. */
    gift: z.uuid().optional(),
    wallet: z.literal(true).optional(),
  })
  .refine((request) => request.tier !== undefined || (request.day && request.slot), {
    message: 'a date and a part of the day, or a tier',
  });
export type QuoteBookInstantRequest = z.infer<typeof QuoteBookInstantRequest>;

/**
 * Why a booking from the price page was refused:
 *
 *   slot_unavailable     no eligible handyman can start it then: pick another day
 *   no_day_left          a flexible booking: no eligible handyman is free on any day she left
 *   not_instant          the job has no price to book yet (guide range)
 *   already_accepted     it is already paid for
 *   payment_in_progress  a payment is already under way
 *   quote_changed        the price changed: reload
 */
export const PICKS_BOOK_REFUSALS = [
  'slot_unavailable',
  'no_day_left',
  'not_instant',
  'already_accepted',
  'payment_in_progress',
  'quote_changed',
] as const;
export type PicksBookRefusal = (typeof PICKS_BOOK_REFUSALS)[number];

/** The answer to an earlier time: `take` it, or keep things as they are. */
export const QuoteEarlierAnswer = z.strictObject({ offerId: id, take: z.boolean() });
export type QuoteEarlierAnswer = z.infer<typeof QuoteEarlierAnswer>;

/** The price page's picks routes. `:token` is the quote link's token. */
export const PICKS_QUOTE_PAGE_ROUTES = {
  /**
   * GET: Handy's price or guide range, and what is booked. Reads only. With `?declined=key1,key2`
   * (the line keys she crossed off, comma-separated), Handy's instant price and deposit are what
   * booking it with those lines declined charges; a key the quote does not have, or one against her
   * recorded answers, is a 409 `lines_fixed`.
   */
  picks: '/public/v1/quotes/:token/picks',
  /** POST a `QuoteBookInstantRequest`: book Handy's price as the first available handyman. Answers a checkout started. */
  bookInstant: '/public/v1/quotes/:token/picks/instant',
  /**
   * POST a `QuoteEarlierAnswer` to the earlier time offered. Answers the picks view. 409
   * `earlier_gone` when the offer is over or the time can no longer be had: nothing has changed.
   */
  earlier: '/public/v1/quotes/:token/picks/earlier',
} as const;

// ---------------------------------------------------------------- the desk

/** Ben vets a handyman for customer picks: approved by him, and insured until a day. Both, or he is never put to a customer. */
export const HandymanVettingRequest = z.strictObject({
  approved: z.boolean(),
  /** The last day his insurance covers. Null: no insurance on record. */
  insuredUntil: day.nullable(),
});
export type HandymanVettingRequest = z.infer<typeof HandymanVettingRequest>;

export const HandymanVettingView = z.object({
  partyId: id,
  approved: z.boolean(),
  insuredUntil: day.nullable(),
});
export type HandymanVettingView = z.infer<typeof HandymanVettingView>;

export const PICKS_DESK_ROUTES = {
  /** Ben approves a handyman for customer picks and records his insurance. */
  deskHandymanVetting: {
    path: '/v1/desk/handymen/:partyId/vetting',
    method: 'POST',
    anyOf: ['handymen.manage'],
    body: HandymanVettingRequest,
    response: HandymanVettingView,
  },
} as const;
