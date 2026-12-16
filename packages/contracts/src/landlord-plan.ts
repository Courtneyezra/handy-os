/**
 * The landlord plan: a monthly fee for each home, paid by a saved card, with a spending limit under
 * which Handy books a repair without asking. Its rules, the agreement a landlord agrees to, and the
 * landlord's routes (`myPlan…` in `API_ROUTES`).
 *
 * Spread into `API_ROUTES` (./api). Imports only from zod.
 */
import { z } from 'zod';

/** The notice the agreement promises before a change to its price or terms starts. */
export const LANDLORD_TERMS_NOTICE_DAYS = 30;

export const LANDLORD_PLAN = {
  /** What a home joining the plan now pays a month, VAT included. A home keeps the price it joined at. */
  monthlyFeePence: 3000,
  /** Added for each let room of a home beyond its first, VAT included. */
  roomFeePence: 500,
  /** What a home's two planned visits cost Handy a month: a manager plan without visits is this much cheaper. */
  visitsPence: 1000,
  minimumMonths: 12,
  /** Counted in whole days after the day of joining. */
  coolingOffDays: 14,
  /** What a new plan starts with; each landlord changes their own. */
  spendingLimitPence: 15_000,
  emergencyLimitPence: 25_000,
  /** Days after a charge first fails on which the saved card is tried again. */
  retryAfterDays: [3, 7],
  reminderEveryMonths: 6,
} as const;

/** The monthly price a home joins at: the home price, less what the visits cost where the plan has none. */
export const joinPricePence = (visits: boolean): number =>
  LANDLORD_PLAN.monthlyFeePence - (visits ? 0 : LANDLORD_PLAN.visitsPence);

/** The first agreement version that charges the room fee: a home put on a plan agreed to an earlier version pays none. */
export const ROOM_FEE_FROM_AGREEMENT_VERSION = 4;

export const joiningRoomFeePence = (agreementVersion: number): number =>
  agreementVersion >= ROOM_FEE_FROM_AGREEMENT_VERSION ? LANDLORD_PLAN.roomFeePence : 0;

/**
 * What one home pays a month: the price it joined at, plus the room fee it joined under for each let
 * room beyond the first. A home on the plan before the room fee existed joined under no fee, so it keeps
 * its price however many rooms it lets. `letRooms` is the home's recorded count; null, a home let to one
 * household, counts as one room. Every caller passes it, so no price leaves the rooms out by default.
 */
export const homeMonthlyPence = (
  joinedPence: number,
  joinedRoomFeePence: number,
  letRooms: number | null,
): number => joinedPence + joinedRoomFeePence * Math.max(0, Math.floor(letRooms ?? 1) - 1);

/**
 * The founding offer: the first `homes` homes to join the plan have their first month free, each home
 * counted once. It is a count, not a clock: nothing about it ends on a date.
 */
export const FOUNDING_OFFER = { homes: 50 } as const;

/** The most either limit can be set to. */
export const LANDLORD_LIMIT_MAX_PENCE = 100_000;

/**
 * The agreement in the words the captain was shown. A plan records the version agreed to, so any
 * change to these words is a new version. `approvedOn` null keeps joining closed: no landlord may be
 * charged under wording the captain has not approved.
 */
export const LANDLORD_AGREEMENT: {
  readonly version: number;
  readonly approvedOn: string | null;
  readonly sections: readonly {
    readonly title: string;
    readonly paragraphs: readonly string[];
    readonly points?: readonly string[];
  }[];
} = {
  version: 4,
  // Version 4 prices each home by the price it joined at and adds the room fee; joining waits for the captain to approve its words.
  // Version 3 replaced "We do not promise night call-outs" with night make-safe visits and added the rental-database
  // pack (on top of version 2's founding offer): the captain approved those words on 9 December 2026.
  approvedOn: null,
  sections: [
    {
      title: 'The price',
      paragraphs: [
        '£30 a month for each home on your plan, VAT included, by the card you save. You pay the first month today, then the same date each month.',
        'A home that is let room by room costs £5 a month more for each let room after the first. A home keeps the price it joined at: if the price for new homes goes up later, the homes already on your plan stay at the price they joined at. Homes already on your plan before this version pay no room fee: a shared house on your plan keeps its £30.',
      ],
    },
    {
      title: 'If you manage homes for other owners',
      paragraphs: [
        'If you look after homes for their owners, you may instead choose the manager plan when you join. It is the same plan with the same repairs, and £10 a month less for each home: £20 a month, VAT included. It has no planned visits, and we book none for its homes. The room fee and everything else here is the same, and a home keeps the price it joined at. You choose between the two plans when you join.',
      ],
    },
    {
      title: 'Your first month free',
      paragraphs: [
        'The first 50 homes to join the plan have their first month free: nothing is taken for them today, and the monthly price for each is taken a month after you join. A free home’s first visit is booked once its first month is paid. If only some of your homes are among the first 50, you pay today for the others. When 50 homes have joined, the offer is over; nothing else about it changes with the date.',
      ],
    },
    {
      title: 'What you get for each home',
      points: [
        'Your tenants report repairs to us, and we send you each price before the work.',
        'Two planned visits a year, each with up to one hour of small fixes.',
        'A record of the home: visit reports, photos, papers, repairs and what they cost.',
        'The answers for your home’s entry in the rental database, ready to copy, and a reminder before a paper runs out.',
      ],
      paragraphs: [
        'The monthly fee does not pay for repairs, which each have their own price. It is not insurance. We do no gas work. We do not register your homes for you: you make each entry and pay its registration fee yourself.',
        'When your tenant reports an emergency with danger now, outside daytime working hours, and a handyman is on call, we send them to make the home safe and charge the visit to your saved card within your emergency limit. It only makes the home safe: anything more is priced separately and booked in working hours. We tell you and your tenant the time the handyman gives, but we promise no other arrival time, and no cover on a night nobody is on call. We never send a handyman to a gas smell: call the gas emergency line.',
      ],
    },
    {
      title: 'We price your repairs first',
      paragraphs: [
        'For your first 12 months, you ask us to price each repair at the homes on your plan before you ask anyone else. You can say no to any price and use someone else.',
      ],
    },
    {
      title: 'Booking without asking you',
      paragraphs: [
        'Your spending limit starts at £150. When a repair is priced at or under it and your tenant has told us when they are in, we book it, take the booking deposit from your saved card and tell you straight away. You pay the rest as for any repair.',
        'Your emergency limit starts at £250. When your tenant reports an emergency and the repair is priced at or under it, we book the first handyman free, or at night send the handyman on call, and tell you straight away.',
        'You can change either limit at any time, or set it to £0 so we always ask. While a limit is above £0, you ask us to start that work straight away, even inside your first 14 days.',
      ],
    },
    {
      title: 'Homes and payments',
      paragraphs: [
        'A home you add to your plan is charged from your next payment date, at the price and room fee on your plan when you add it. You can take a home off if you have sold it or stopped letting it, and it is not charged from your next payment date.',
        'If a payment fails, we try again after 3 days and after 7 days, tell you how to change your card, and stop booking without asking you. If it still fails, someone at Handy will contact you.',
      ],
    },
    {
      title: 'How long it lasts',
      paragraphs: [
        'The plan lasts at least 12 months. After that it carries on month by month until you leave.',
      ],
    },
    {
      title: 'Your first 14 days',
      paragraphs: [
        'You can cancel within 14 days of joining, for any reason, and we pay back every monthly fee you have paid. Repairs you have had done are still payable at their agreed price.',
      ],
    },
    {
      title: 'Leaving',
      paragraphs: [
        'You can leave on your page at any time. In your first 12 months, the plan ends when those 12 months end, and you pay until then. After that, it ends at the end of the month you have paid for, and nothing more is taken.',
      ],
    },
    {
      title: 'Reminders and changes',
      paragraphs: [
        'Every 6 months, including before your first 12 months end, we remind you what you pay and how to leave. We give you 30 days’ notice of any change to the price or these terms, and you may leave before it starts, even inside your first 12 months.',
      ],
    },
  ],
};

/** `joining` until the first payment arrives; a plan that is leaving stays `active` until its end. */
export const LANDLORD_PLAN_STATUSES = ['joining', 'active', 'ended'] as const;
export type LandlordPlanStatus = (typeof LANDLORD_PLAN_STATUSES)[number];

export const LANDLORD_PLAN_END_REASONS = ['cooling_off', 'left', 'not_completed', 'erased'] as const;
export type LandlordPlanEndReason = (typeof LANDLORD_PLAN_END_REASONS)[number];

/**
 * `due` is still to be taken or taken again, `failed` has run out of tries and waits for a person or
 * a new card, `void` was dropped because the plan ended before it was paid.
 */
export const LANDLORD_CHARGE_STATUSES = ['due', 'failed', 'paid', 'refunded', 'void'] as const;
export type LandlordChargeStatus = (typeof LANDLORD_CHARGE_STATUSES)[number];

/** The messages a landlord gets about their plan. */
export const LANDLORD_PLAN_NOTICES = [
  'joined',
  'payment_failed',
  'payment_gave_up',
  'reminder',
  'ended',
  'ended_owing',
  'terms_change',
] as const;
export type LandlordPlanNotice = (typeof LANDLORD_PLAN_NOTICES)[number];

/**
 * Their words: `{{1}}` first name, `{{2}}` the address of their homes page, where they sign in, change
 * their card, set their limits and leave. `terms_change` also has `{{3}}`, the day the new terms start: the
 * agreement promises 30 days' notice (`LANDLORD_TERMS_NOTICE_DAYS`).
 */
export const LANDLORD_PLAN_WORDS: Readonly<Record<LandlordPlanNotice, string>> = {
  joined:
    'Hi {{1}}, you are on the Handy Services landlord plan. Your card is saved. You can cancel within 14 days for a full refund, and see or change your plan here: {{2}}',
  payment_failed:
    'Hi {{1}}, the monthly payment for your landlord plan did not go through. We will try again. You can change your card here: {{2}} Until it is paid we will ask you before booking any repair.',
  payment_gave_up:
    'Hi {{1}}, we still could not take the monthly payment for your landlord plan. Please change your card here: {{2}} Someone at Handy will be in touch.',
  reminder:
    'Hi {{1}}, a reminder that you pay a month for each home on your Handy Services landlord plan: the price it joined at, and £5 more for each let room after the first in a house let room by room. You can see your payments or leave here: {{2}}',
  ended:
    'Hi {{1}}, your Handy Services landlord plan has ended and nothing more will be taken each month. {{2}}',
  terms_change:
    'Hi {{1}}, your Handy Services landlord plan has new terms from {{3}}: each home keeps the price it joined at, and a house let room by room pays £5 a month more for each let room after the first. Homes already on your plan pay no room fee. You can read them, and leave before then, here: {{2}}',
  ended_owing:
    'Hi {{1}}, your Handy Services landlord plan has ended, but a payment that did not go through, and any month before it ended, will still be taken from your card once the failed payment is made. Nothing is taken for after it ended. You can change your card here: {{2}}',
};

/** The yearly recap goes with the plan reminder: `{{1}}` first name, `{{2}}` the recap link. */
export const LANDLORD_PLAN_RECAP_WORDS =
  'Hi {{1}}, your year in review is ready. Your Handy Services landlord plan charges each home monthly at its joining price and terms. See your recap, payments or how to leave here: {{2}}';

/** Sent when a repair is booked within a limit: `{{1}}` first name, `{{2}}` the job's link, `{{3}}` the deposit. */
export const LANDLORD_BOOKED_WORDS =
  'Hi {{1}}, the repair your tenant reported was within your limit, so we have booked it and taken the {{3}} deposit from your saved card. See the price and the booking here: {{2}}';

/**
 * What a night make-safe visit tells the tenant and the landlord, fixed so the words can go by text
 * to someone outside WhatsApp's window. The arrival time is the one the handyman gave: no promise beyond it.
 * Tenant: `{{1}}` first name, `{{2}}` the handyman, `{{3}}` his time. Landlord: `{{1}}` first name, `{{2}}` the
 * home, `{{3}}` the handyman, `{{4}}` his time, `{{5}}` the price.
 */
export const NIGHT_VISIT_TENANT_WORDS =
  'Hi {{1}}, {{2}} from Handy Services is coming to make your home safe tonight and expects to arrive at {{3}}. Please stay clear of the danger until then.';
export const NIGHT_VISIT_LANDLORD_WORDS =
  'Hi {{1}}, your tenant at {{2}} reported an emergency. {{3}} from Handy Services will make the home safe tonight and expects to arrive at {{4}}. The make-safe visit is {{5}}, charged to your saved card within your emergency limit. Anything more is priced separately and booked in working hours.';
/** After it: tenant `{{1}}` first name, `{{2}}` the handyman; landlord adds `{{3}}` the home. */
export const NIGHT_VISIT_SAFE_TENANT_WORDS =
  'Hi {{1}}, {{2}} has made your home safe. Anything more will be priced and booked in working hours, and we will be in touch about it.';
export const NIGHT_VISIT_SAFE_LANDLORD_WORDS =
  'Hi {{1}}, {{2}} has made {{3}} safe. The repair itself will be priced and booked in working hours.';

/**
 * Why a plan change was refused (422):
 *
 *   joining_closed       the agreement is not approved yet
 *   agreement_changed    the version agreed to is not the current one
 *   already_on_plan      this landlord has a plan
 *   no_homes             no home to join with
 *   no_plan              nothing to change
 *   unknown_home         not one of this landlord's homes
 *   managers_only        the plan without visits is for property managers
 *   cards_unavailable    cards cannot be saved just now
 */
export const LANDLORD_PLAN_REFUSALS = [
  'joining_closed',
  'agreement_changed',
  'already_on_plan',
  'no_homes',
  'no_plan',
  'unknown_home',
  'managers_only',
  'cards_unavailable',
] as const;
export type LandlordPlanRefusal = (typeof LANDLORD_PLAN_REFUSALS)[number];

const id = z.uuid();
const day = z.iso.date();
const pence = z.number().int().nonnegative();
const limit = z.number().int().min(0).max(LANDLORD_LIMIT_MAX_PENCE);

export const MyPlan = z.object({
  /** Whether a landlord without a plan may join. */
  open: z.boolean(),
  monthlyFeePence: pence,
  /** What a home costs a month on the plan without visits, offered only to a property manager; null for anyone else. */
  noVisitsFeePence: pence.nullable(),
  /** Whether the running plan includes the two planned visits; true when there is none. */
  visits: z.boolean(),
  /** Founding homes still to be given their first month free: a joining landlord's homes that have not had it are free up to this. */
  foundingHomesLeft: z.number().int().nonnegative(),
  agreementVersion: z.number().int(),
  status: z.enum(['none', ...LANDLORD_PLAN_STATUSES]),
  joinedOn: day.nullable(),
  /** Null when nothing more will be taken. */
  nextCharge: z.object({ on: day, pence }).nullable(),
  /** Set once the landlord has asked to leave, or the plan has ended. */
  endsOn: day.nullable(),
  card: z.object({ brand: z.string(), last4: z.string() }).nullable(),
  /**
   * A monthly payment that has not arrived: still being retried, or out of tries. `later` is the months
   * that passed behind it, which are taken once it is paid.
   */
  owed: z
    .object({
      pence,
      state: z.enum(['retrying', 'failed']),
      nextTryOn: day.nullable(),
      later: z.object({ months: z.number().int(), pence }).nullable(),
    })
    .nullable(),
  spendingLimitPence: pence,
  emergencyLimitPence: pence,
  homes: z.array(
    z.object({
      propertyId: id,
      address: z.string(),
      onPlan: z.boolean(),
      /** What the home pays a month: the price it joined at, or the price it would join at now, with its let rooms. */
      monthlyPence: pence,
      /** Rooms let on their own, as recorded on the home; null: let to one household. */
      letRooms: z.number().int().nullable(),
      /** The home has had its free month, or holds one: joining does not give it another. */
      freeMonthUsed: z.boolean(),
    }),
  ),
  /** What leaving today would do. Null without an active plan that is not already leaving. */
  leaving: z.object({ endsOn: day, refundPence: pence }).nullable(),
  payments: z.array(
    z.object({
      on: day,
      pence,
      homes: z.number().int().nonnegative(),
      status: z.enum(LANDLORD_CHARGE_STATUSES),
    }),
  ),
});
export type MyPlan = z.infer<typeof MyPlan>;

export const JoinPlanRequest = z.strictObject({
  agreementVersion: z.number().int().positive(),
  propertyIds: z.array(id).min(1),
  /** False takes the manager plan without visits; only a property manager may. Left out, the plan has visits. */
  visits: z.boolean().optional(),
});
export type JoinPlanRequest = z.infer<typeof JoinPlanRequest>;

/** The payment provider's own page, where a card is saved and anything owed is paid. */
export const CardPageView = z.object({ url: z.string().min(1) });
export type CardPageView = z.infer<typeof CardPageView>;

export const PlanLimitsRequest = z.strictObject({ spendingLimitPence: limit, emergencyLimitPence: limit });
export type PlanLimitsRequest = z.infer<typeof PlanLimitsRequest>;

export const PlanHomeRequest = z.strictObject({ propertyId: id, onPlan: z.boolean() });
export type PlanHomeRequest = z.infer<typeof PlanHomeRequest>;

/** `leave: false` takes back a request to leave that has not taken effect. */
export const PlanLeaveRequest = z.strictObject({ leave: z.boolean() });
export type PlanLeaveRequest = z.infer<typeof PlanLeaveRequest>;

const decide = ['approvals.decide_own_properties'] as const;

export const LANDLORD_PLAN_ROUTES = {
  myPlan: { path: '/v1/landlord/plan', anyOf: decide, response: MyPlan },
  myPlanJoin: {
    path: '/v1/landlord/plan',
    method: 'POST',
    anyOf: decide,
    body: JoinPlanRequest,
    response: CardPageView,
  },
  myPlanCard: {
    path: '/v1/landlord/plan/card',
    method: 'POST',
    anyOf: decide,
    body: z.strictObject({}),
    response: CardPageView,
  },
  myPlanLimits: {
    path: '/v1/landlord/plan/limits',
    method: 'POST',
    anyOf: decide,
    body: PlanLimitsRequest,
    response: MyPlan,
  },
  myPlanHome: {
    path: '/v1/landlord/plan/homes',
    method: 'POST',
    anyOf: decide,
    body: PlanHomeRequest,
    response: MyPlan,
  },
  myPlanLeave: {
    path: '/v1/landlord/plan/leave',
    method: 'POST',
    anyOf: decide,
    body: PlanLeaveRequest,
    response: MyPlan,
  },
} as const;
