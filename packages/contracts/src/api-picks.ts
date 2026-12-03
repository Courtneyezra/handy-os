/**
 * Customer picks (the founder's decision of 21 Nov 2026): the handyman's offers and claims on the
 * Feed, the customer's named offers and instant booking on the price page, and what the desk sees.
 *
 * A clear job's price page sells Handy's price now, as the first available handyman; an unclear
 * job's shows Handy's guide range and named offers only. Up to three eligible handymen put
 * themselves forward, each with his own price inside the band around Handy's, a day his diary holds
 * for 24 hours, and one free extra from Handy's list. The customer's tap on an offer books him with
 * nothing asked of him. A booking at Handy's price goes on the Feed as a paid job: the first eligible
 * handyman to claim it gets it.
 *
 * Nothing here shows a handyman the customer's name, street or words; nothing shows the customer a
 * handyman's surname or contact.
 *
 * The Feed's routes are in `FEED_ROUTES` (./api-feed); the price page's are `PICKS_QUOTE_PAGE_ROUTES`. Imports only from
 * ./vocabulary, ./money and zod.
 */
import { z } from 'zod';
import { PAYMENT_OPTIONS } from './money';
import {
  DIARY_SLOTS,
  FEED_GUESS_MAX_MINUTES,
  FEED_GUESS_MIN_MINUTES,
  FEED_GUESS_STEP_MINUTES,
  FLEX_TIERS,
  JOB_OFFER_OUTCOMES,
} from './vocabulary';

const id = z.uuid();
const at = z.iso.datetime();
const day = z.iso.date();
const slot = z.enum(DIARY_SLOTS);
const pence = z.number().int().nonnegative();
const count = z.number().int().nonnegative();

/**
 * What a handyman sees a job as, on the Feed:
 *
 *   open         open for offers: he may put himself forward
 *   put_forward  his offer stands, binding, with his day held
 *   claimable    paid at Handy's price: the first eligible handyman to claim it gets it
 *   claimed      he holds it, from a claim
 *   won          the customer picked his offer
 *   not_picked   the customer picked someone else (`yourOffer.outcome` says why, in a word)
 *   lapsed       his offer ran 24 hours unpicked
 *   taken        someone else holds it, or it is Ben's now
 *   unavailable  he may not act on it (`why`)
 */
export const PICKS_FEED_STATES = [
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
export type PicksFeedState = (typeof PICKS_FEED_STATES)[number];

/** Why he can neither claim nor put himself forward. */
export const PICKS_UNAVAILABLE_WHY = [
  'not_eligible',
  'barred',
  'taken',
  'offers_full',
  'already_offered',
  'closed',
  'held_by_you',
] as const;

/** Why a handyman may not take a job, in the order the eligibility rule checks. */
export const PICKS_NOT_ELIGIBLE = ['not_approved', 'not_insured', 'trade', 'accreditation', 'area'] as const;
export const PicksNotEligible = z.object({
  reason: z.enum(PICKS_NOT_ELIGIBLE),
  trades: z.array(z.string()),
});
export type PicksNotEligible = z.infer<typeof PicksNotEligible>;

/**
 * Why a handyman's offer, claim or drop was refused (409 or 422, `{ error }`):
 *
 *   not_eligible      not approved by Ben, not insured, not his trade, or too far
 *   barred            he dropped a job inside 48 hours of it: a week without claiming
 *   taken             someone holds it, or the customer has booked
 *   offers_full       three offers already stand
 *   already_offered   his offer already stands on this job
 *   outside_band      his price is not inside the band around Handy's, in whole pounds
 *   unknown_material  a material he named is not on the price list, or its line is not on the job
 *   material_needs_cost  a part he added that is not on the price list has no estimated cost
 *   part_times_mismatch  his times are not one for each part of the job as it is sold now: reload
 *   extra_not_listed  his free extra is not on Handy's list
 *   day_unavailable   his diary cannot take the job that day
 *   closed            the job is not open for offers, or not up to claim
 *   not_yours         a drop of a job he does not hold
 */
export const PICKS_HANDYMAN_REFUSALS = [
  'not_eligible',
  'barred',
  'taken',
  'offers_full',
  'already_offered',
  'outside_band',
  'unknown_material',
  'material_needs_cost',
  'part_times_mismatch',
  'extra_not_listed',
  'day_unavailable',
  'closed',
  'not_yours',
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
  /**
   * The mark-up materials are charged at, in basis points, for the offer form to work out what his
   * changes do to the price. Null unless he can put himself forward: a paid job shows him cost only.
   */
  markupBps: z.number().int().nonnegative().nullable(),
});
export type PicksMaterials = z.infer<typeof PicksMaterials>;

/** One material of his own list for a line: a price-list item by its ref, or a part he names with what he expects it to cost. */
export const FeedOfferMaterial = z.strictObject({
  ref: z.string().trim().min(1).max(120).nullable().optional(),
  name: z.string().trim().min(1).max(80).optional(),
  quantity: z.number().int().min(1).max(500),
  /** His estimate of what one costs, for a part not on the price list. A listed item's cost is the list's. */
  unitCostPence: z.number().int().min(0).max(200_000).optional(),
  customerSupplies: z.boolean().optional(),
});
export type FeedOfferMaterial = z.infer<typeof FeedOfferMaterial>;

/** The price list searched for a material to add to his offer. Costs are trade cost, never a customer price. */
export const FeedMaterialSearchView = z.object({
  items: z.array(z.object({ ref: z.string(), name: z.string(), unit: z.string(), unitCostPence: pence })),
});
export type FeedMaterialSearchView = z.infer<typeof FeedMaterialSearchView>;

export const PicksYourOffer = z.object({
  offerId: id,
  pricePence: pence,
  /** His pay share of his own price. */
  payPence: pence,
  day,
  slot,
  extra: z.string(),
  /** 24 hours after he made it. */
  expiresAt: at,
  status: z.enum(['standing', 'won', 'not_picked', 'lapsed']),
  /** The one word he is told. Null while it stands. */
  outcome: z.enum(JOB_OFFER_OUTCOMES).nullable(),
  /** Who won, by first name, when he was not picked. */
  wonBy: z.string().nullable(),
  slotHeld: z.boolean(),
});

/** The picks block on a job's Feed post. Null on a post with nothing to claim or offer for. */
export const FeedPicksView = z.object({
  jobId: id,
  state: z.enum(PICKS_FEED_STATES),
  action: z.enum(['claim', 'offer', 'none']),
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
   * Handy's price for the job: what his offer's band is round. Null on a paid job (to claim, or
   * claimed): there he is shown his pay, never the price the customer paid (the founder's decision,
   * 21 Nov 2026).
   */
  handyPricePence: pence.nullable(),
  /** His pay at Handy's price (the usual pay share): what a paid job pays him if he claims it. */
  handyPayPence: pence,
  /** The customer's booked day on a job to claim, or that he holds; null while it is open for offers. */
  day: day.nullable(),
  slot: slot.nullable(),
  /**
   * His soonest free day for this job in his own diary over the next fortnight, through the one
   * resolver: the offer form's starting day. Null unless he can put himself forward, or when his
   * diary has no room.
   */
  soonest: z.object({ day, slot }).nullable(),
  /**
   * The days he may offer for this job, soonest first: each free day and slot in his own diary over
   * the next fortnight, through the one resolver, for the first few days that have room. The first is
   * `soonest`, the day his offer starts on. Empty unless he can put himself forward.
   */
  days: z.array(z.object({ day, slot })).optional(),
  /** The prices he may offer: inclusive, whole pounds. Both 0 on a paid job, as `handyPricePence` is null there. */
  band: z.object({
    minPence: pence,
    maxPence: pence,
    /**
     * His pay, in pence, at each whole-pound price from `minPence` to `maxPence` inclusive (index 0
     * is `minPence`, then a pound more each step), worked as his offer would be written. For the
     * offer form's live "to the customer, for you". Null unless he can put himself forward.
     */
    payByPound: z.array(pence).nullable(),
  }),
  /**
   * What the confirm slide suggests his price from. Set once he has set his own time for every part
   * of the post (the post is `guessed`) while he can put himself forward (`action` is `offer`), null
   * otherwise: Handy's time for the job can be worked back from these two figures, so they come with
   * the reveal and not before, and a paid job never shows him anything a customer price could be
   * worked back from.
   *
   *   suggested labour  =  his minutes over the parts  x  `labourPencePerMinute`, to the penny
   *   suggested price   =  `handyPricePence` - `handyLabourPence` + suggested labour
   *                        + what his changes to the materials add (as the band already moves),
   *                        then to whole pounds and clamped into `band`
   *
   * A handyman whose times add up to Handy's is suggested Handy's price. "To the customer" is the
   * price he lands on; "for you" is `band.payByPound` at that price, as it is today: his pay moves
   * with his price, never with his times.
   */
  suggest: z
    .object({
      /**
       * Handy's labour price to the customer for each minute of Handy's time on the parts as sold
       * (no either-or option): the labour in Handy's price (after the minimum charge, any discount
       * and rounding) over Handy's minutes. Not a whole number; null when Handy has no time on the job to measure from.
       */
      labourPencePerMinute: z.number().nonnegative().nullable(),
      /** The labour in Handy's price: what `band` moves, and what his own times re-suggest. */
      handyLabourPence: pence,
      /**
       * How many parts there are to time, the job as sold and any either-or option beside it:
       * `partMinutes` on his offer has exactly this many.
       */
      parts: count,
    })
    .nullable()
    .optional(),
  /**
   * The materials the job allows for, at cost. On a job open for offers he may change them with his
   * price; on a paid job they are what he buys and is repaid for by receipt. Never a customer price.
   */
  materials: PicksMaterials,
  /** Handy's list of free extras: an offer names exactly one. */
  extras: z.array(z.string()),
  /** When the 20-minute window for offers closes. For display: offers still stand after it. */
  offersCloseAt: at.nullable(),
  offersStanding: count,
  yourOffer: PicksYourOffer.nullable(),
  yourClaim: z
    .object({
      day,
      slot,
      /** Dropping now bars him from claiming for a week (inside 48 hours of the job). */
      dropBars: z.boolean(),
    })
    .nullable(),
  /** He is barred from claiming until then. Null when he is free to. */
  barredUntil: at.nullable(),
});
export type FeedPicksView = z.infer<typeof FeedPicksView>;

/**
 * The free extra his quotes carry: Handy's list as it stands, and the line he chose on his Me page.
 * `chosen` is null until he chooses, and when the line he chose has since left the list: the first
 * on the list goes with his quote then.
 */
export const FeedFreeExtraView = z.object({
  extras: z.array(z.string()),
  chosen: z.string().nullable(),
});
export type FeedFreeExtraView = z.infer<typeof FeedFreeExtraView>;

/** He chooses his free extra: one line of Handy's list, as the list words it. */
export const FeedFreeExtraRequest = z.strictObject({ extra: z.string().trim().min(1).max(120) });
export type FeedFreeExtraRequest = z.infer<typeof FeedFreeExtraRequest>;

/** His offers and claims, newest first: what the Feed's own list of his shows. */
export const FeedMineView = z.object({
  barredUntil: at.nullable(),
  items: z.array(
    z.object({ postId: id, title: z.string(), district: z.string().nullable(), picks: FeedPicksView }),
  ),
});
export type FeedMineView = z.infer<typeof FeedMineView>;

/**
 * He puts himself forward: his price (whole pounds, inside the band), his day, and one free extra.
 * `materials` is his own list for the lines whose materials he changed, each in full; a line he
 * leaves out keeps Handy's. The band is on labour only, so it moves with what his changes do to the
 * materials: his price is the labour he chose plus the materials as he has them.
 */
export const FeedOfferRequest = z.strictObject({
  pricePence: z.number().int().positive(),
  day,
  slot,
  extra: z.string().trim().min(1).max(120),
  /**
   * His own time for each part, in the post's part order, as the Feed's tape gives it: how he arrived at his
   * price. Exactly `suggest.parts` of them, or the offer is refused `part_times_mismatch`. Left out,
   * the offer is as it was before he could send times.
   */
  partMinutes: z
    .array(
      z
        .number()
        .int()
        .min(FEED_GUESS_MIN_MINUTES)
        .max(FEED_GUESS_MAX_MINUTES)
        .multipleOf(FEED_GUESS_STEP_MINUTES),
    )
    .max(40)
    .optional(),
  materials: z
    .array(
      z.strictObject({
        lineKey: z.string().trim().min(1).max(80),
        items: z.array(FeedOfferMaterial).max(60),
      }),
    )
    .max(40)
    .optional(),
});
export type FeedOfferRequest = z.infer<typeof FeedOfferRequest>;

// ---------------------------------------------------------------- the customer's price page

/** A named offer as the customer sees it: first name, rating or New to Handy, his price, day and extra. */
export const QuotePickOffer = z.object({
  offerId: id,
  handyman: z.object({
    firstName: z.string(),
    /** A short-lived read link, or null: the page shows his initials. */
    photoUrl: z.string().nullable(),
    /** Null for a handyman new to Handy. */
    rating: z.number().nullable(),
    /** Show "New to Handy", "ID and insurance checked" and the guarantee. */
    newToHandy: z.boolean(),
    /** His completed jobs with Handy. */
    jobsDone: z.number().int().nonnegative(),
    /** From his base to the job, to 0.1 of a mile; null while either has no place. */
    distanceMiles: z.number().nonnegative().nullable(),
  }),
  /** His price: what Handy charges for him. */
  totalPence: pence,
  depositPence: pence,
  /** The day his offer holds. */
  day,
  slot,
  /**
   * The days the customer may book him on, read from his diary through the one resolver, soonest
   * first: the day his offer holds, always (the page selects it until she picks another), and up to
   * four more he could start the job on over the next 14 days. In the shape of Handy's price's `days`.
   */
  availableDays: z
    .array(z.object({ day, slots: z.array(slot).min(1) }))
    .min(1)
    .max(5),
  freeExtra: z.string(),
  expiresAt: at,
  /**
   * Whether booking him on the jobs she keeps would go through: false when the picks read was given
   * `?declined=` and the booking would refuse those lines (the business's contribution floor, the
   * commercial envelope, lines that cannot be kept). Always true with nothing declined.
   */
  bookable: z.boolean(),
});
export type QuotePickOffer = z.infer<typeof QuotePickOffer>;

export const QuotePicksView = z.object({
  /**
   * A person approved this price (a handyman with the job, or Ben), or a handyman already holds the job:
   * the page is the ordinary quote page, and none of the rest of this view is for showing.
   */
  held: z.boolean(),
  /** instant: Handy's price bookable now as the first available handyman. guide: the range, and named offers only. */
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
       * of the scope, so Handy AI's price carries the fixed-price guarantee on top, and the job is checked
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
    })
    .nullable(),
  guide: z.object({ lowPence: pence, highPence: pence }).nullable(),
  /** Up to three, soonest day first. */
  offers: z.array(QuotePickOffer).max(3),
  offersCloseAt: at.nullable(),
  /** Ten minutes on with no offer, on a job with no instant price: prices from our handymen are on their way. */
  pricesComing: z.boolean(),
  /**
   * How many vetted handymen near the job can see it on the Feed while offers are open: a real count,
   * for the page's "handymen near you have your job". Zero once offers close or it is booked.
   */
  handymenLooking: z.number().int().nonnegative(),
  booked: z
    .object({
      kind: z.enum(['instant', 'offer']),
      day,
      slot,
      /** Booked as Priority with no day picked: `day` is the one held for it, inside its promise. */
      priority: z.boolean(),
      /** Null on an instant booking nobody has claimed yet. */
      handyman: z.object({ firstName: z.string() }).nullable(),
    })
    .nullable(),
});
export type QuotePicksView = z.infer<typeof QuotePicksView>;

/**
 * Book Handy's price as the first available handyman. The customer's quote page abilities stay: the
 * lines she declines (`declined`, by line key) are not charged or done, and a date tier she picks
 * (`tier`, with `days` for one that offers up to some days) is priced and taken as on any checkout.
 * A day and a part of the day, or a tier. Priority names no day: one sent is refused, and the first
 * open one inside its promise is held.
 */
export const QuoteBookInstantRequest = z
  .strictObject({
    day: day.optional(),
    slot: slot.optional(),
    paymentOption: z.enum(PAYMENT_OPTIONS),
    tier: z.enum(FLEX_TIERS).optional(),
    days: z.array(day).min(1).max(14).optional(),
    declined: z.array(z.string().min(1).max(80)).max(50).optional(),
    /** The customer ticked the early-start request: Priority is booked only with it. */
    startWithinCancellationPeriod: z.literal(true).optional(),
    wallet: z.literal(true).optional(),
  })
  .refine((request) => request.tier !== undefined || (request.day && request.slot), {
    message: 'a date and a part of the day, or a tier',
  });
export type QuoteBookInstantRequest = z.infer<typeof QuoteBookInstantRequest>;

/**
 * Book a named offer. His price is on the lines she keeps: those she declines are not charged or done.
 * `day` (and `slot`) books him on another of his available days instead of the day his offer holds:
 * the price does not change with the day. Left out, or his held day, books the held day.
 */
export const QuoteBookOfferRequest = z.strictObject({
  paymentOption: z.enum(PAYMENT_OPTIONS),
  day: day.optional(),
  slot: slot.optional(),
  declined: z.array(z.string().min(1).max(80)).max(50).optional(),
  wallet: z.literal(true).optional(),
});
export type QuoteBookOfferRequest = z.infer<typeof QuoteBookOfferRequest>;

/**
 * Why a booking from the price page was refused:
 *
 *   offer_gone           the offer lapsed, or the customer already picked
 *   slot_unavailable     no eligible handyman can start it then: pick another day
 *   not_instant          the job sells only named offers (guide range)
 *   already_accepted     it is already paid for
 *   payment_in_progress  a payment is already under way
 *   quote_changed        the price changed: reload
 */
export const PICKS_BOOK_REFUSALS = [
  'offer_gone',
  'slot_unavailable',
  'not_instant',
  'already_accepted',
  'payment_in_progress',
  'quote_changed',
] as const;
export type PicksBookRefusal = (typeof PICKS_BOOK_REFUSALS)[number];

/** The price page's picks routes. `:token` is the quote link's token. */
export const PICKS_QUOTE_PAGE_ROUTES = {
  /**
   * GET: Handy's price or guide range, the named offers, and what is booked. Reads only. With
   * `?declined=key1,key2` (the line keys she crossed off, comma-separated), Handy's instant price and
   * each offer's total and deposit are what booking it with those lines declined charges; a key the
   * quote does not have, or one against her recorded answers, is a 409 `lines_fixed`.
   */
  picks: '/public/v1/quotes/:token/picks',
  /** POST a `QuoteBookInstantRequest`: book Handy's price as the first available handyman. Answers a checkout started. */
  bookInstant: '/public/v1/quotes/:token/picks/instant',
  /** POST a `QuoteBookOfferRequest`: book this named offer. Answers a checkout started. */
  bookOffer: '/public/v1/quotes/:token/picks/offers/:offerId/book',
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
