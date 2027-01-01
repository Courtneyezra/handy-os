/**
 * The date tiers' arithmetic and rules (WP5, PRD requirement 21): Pick a Day at full price, Flex and
 * Relax at a discount for leaving the day to the route, and Priority, the next working day or within
 * 48 hours, at a published premium on labour (call C3a, 22 Oct 2026: +20% of labour, at least £20 and
 * at most £60). The premium is the same for everyone and never moves with demand: nothing reads the
 * diary's load to set it, and the diary only decides whether Priority is offered at all. The discount is on labour only, never on
 * materials for new quotes, and is shown as "−10% on labour" (call C6a, 22 Oct 2026): materials carry only their
 * markup, so a discount on them would sell them at about cost. The values are config
 * (`packages/quoting/flex-tiers.json`), ported from the old app's three-tier flex booking; the
 * discount is computed here, deterministically, and stored only by the one price writer. No model
 * ever sees or sets it (PRD section 7, non-negotiable 1).
 *
 * Proved by `flex.test.ts`.
 */
/** A tier's id. Mirrors `FLEX_TIERS` in @handy-os/contracts, which this package may not import. */
export type FlexTier = 'pick_a_day' | 'flex' | 'relax' | 'priority';

/** A tier's published premium on labour: a share of it, held between a least and a most. */
export interface TierPremium {
  /** On the labour, in basis points (2000 is 20%). */
  labourBps: number;
  minPence: number;
  maxPence: number;
  pullback?: {
    neutral: Pick<TierPremium, 'labourBps' | 'minPence' | 'maxPence'>;
    scaleBps: number;
  };
}

/**
 * Who chooses the day within a tier's window. `exact_date`: the customer picks one day. `up_to_dates`:
 * the customer offers up to `maxDates` days within the window and the route picks one of them.
 * `business_picks`: the customer gives the window and the business picks the day, confirming it
 * `confirmNoticeHours` ahead.
 */
export type FlexChooser = 'exact_date' | 'up_to_dates' | 'business_picks';

export interface FlexTierRule {
  tier: FlexTier;
  /** The customer-facing name and the line under it. */
  label: string;
  summary: string;
  /** Off the labour, in basis points (1000 is 10%). */
  discountBps: number;
  /** The days the job may land in once chosen: 1 for an exact date (the old app's window). */
  windowDays: number;
  /** How far ahead, from the first bookable day, the days on offer reach. */
  horizonDays: number;
  chooser: FlexChooser;
  /** For `up_to_dates`: how many days the customer may offer. */
  maxDates: number;
  /** For `business_picks`: how far ahead the chosen day is confirmed to the customer. */
  confirmNoticeHours: number;
  /** Shown as the most popular choice. */
  popular: boolean;
  /** Priority's premium on labour. A tier with one takes no discount. */
  premium?: TierPremium;
  /** Pick a Day's published route bands: what each date adds by what it costs his route. */
  routeBands?: RouteBands;
}

/**
 * Pick a Day's route bands (hos-day-packer-strategy; the captain's Q1 of 27 Oct 2026, "handyman keeps
 * premium"): a chosen date costs nothing extra on a day he already works near the job, and a
 * published sum more when it takes him further on a day he works, or opens a day he has no work on.
 * Commercial overrides are owned by ../../quoting/README.md#confirmed-commercial-pricing-off-by-default.
 */
export interface RouteBands {
  /** What a Saturday or Sunday visit adds, frozen with the date. */
  weekendPence?: number;
  /** What an evening visit adds, on a weekday or at a weekend, frozen with the date. */
  eveningPence?: number;
  /** A day he works where the job adds at most this much driving is nearby, at `nearbyPence`. */
  nearbyMaxAddedMinutes: number;
  nearbyPence: number;
  /** A day he works where the job adds more driving than that. */
  workedPence: number;
  /** A day he has no work on: the job opens it. */
  newDayPence: number;
  /** Opening a day whose round trip from his base is longer than this costs `farNewDayPence`. */
  farRoundTripMinutes: number;
  farNewDayPence: number;
}

/** The longest job, in minutes, that may be booked into an evening: an evening holds three hours. */
export const EVENING_LONGEST_JOB_MINUTES = 180;

/** Whether a job of `jobMinutes` fits an evening. */
export const fitsEvening = (jobMinutes: number): boolean => jobMinutes <= EVENING_LONGEST_JOB_MINUTES;

/**
 * What the time of one visit adds: the weekend extra for a Saturday or Sunday, the evening extra for
 * an evening, both for a weekend evening (£20 + £50 = £70 at the launch figures). A job of several
 * visits pays it for each visit that falls in such a time, so the caller sums one call per visit.
 * An evening that the job is too long for adds nothing here: the page does not offer it.
 */
export function visitExtraPence(
  bands: Pick<RouteBands, 'weekendPence' | 'eveningPence'>,
  visit: { weekend: boolean; evening: boolean },
): number {
  return (visit.weekend ? (bands.weekendPence ?? 0) : 0) + (visit.evening ? (bands.eveningPence ?? 0) : 0);
}

/** Which band a day is in. Mirrors `ROUTE_BAND_KINDS` in @handy-os/contracts, which this package may not import. */
export type RouteBandKind = 'nearby' | 'worked' | 'new_day' | 'new_day_far';

export interface RouteBand {
  kind: RouteBandKind;
  pence: number;
  /** What a visit alone on the day adds to reach the pay floor, already inside `pence`; absent when nothing was added. */
  lonePence?: number;
  /** On a date the lone-visit charge was priced for: what kind of date it is, so a neutral price adds its own time extras for it, never this price's. Marks a lone date, lifted or not. */
  loneDate?: { weekend: boolean; evening: boolean; visits: number };
  /** The work pay, floor and VAT the floor was worked from, so a neutral price reckons the same visit on its own tariff. */
  loneVisit?: {
    payPence: number;
    floorPence: number;
    /** The rate the band is charged at: the highest of the lines kept. */
    vatRateBps: number;
    /** Each line's own VAT rate by line key, as the neutral pay reckoning reads it. */
    lineVatRateBps?: Record<string, number>;
    /** The time each line carries beyond its minutes, by line key. */
    allowanceMinutes?: Record<string, number>;
  };
}

/**
 * A day's band from what the route measured: how many of his jobs are on it already, and the
 * driving the job adds to it (on a day he has no work on, the round trip from his base).
 */
export function routeBandOf(
  bands: RouteBands,
  route: { jobsThatDay: number; addedDriveMinutes: number },
): RouteBand {
  if (route.jobsThatDay > 0)
    return route.addedDriveMinutes <= bands.nearbyMaxAddedMinutes
      ? { kind: 'nearby', pence: bands.nearbyPence }
      : { kind: 'worked', pence: bands.workedPence };
  return route.addedDriveMinutes > bands.farRoundTripMinutes
    ? { kind: 'new_day_far', pence: bands.farNewDayPence }
    : { kind: 'new_day', pence: bands.newDayPence };
}

/** How a day's band reads on its tile: "We're nearby" at no extra cost, else what it adds. */
export function routeBandLabel(band: RouteBand): string {
  if (band.pence <= 0) return band.kind === 'nearby' ? 'We’re nearby' : '';
  const pounds = band.pence / 100;
  return `+£${Number.isInteger(pounds) ? pounds : pounds.toFixed(2)}`;
}

/**
 * A day's band as the customer's page and the public price routes show it: its kind, its charge and its label.
 * The stored band also holds the handyman's work pay and the floor the lone-visit charge was set from, which
 * belong to the business and never leave it.
 */
export function publicRouteBand(band: RouteBand): { kind: RouteBand['kind']; pence: number; label: string } {
  return { kind: band.kind, pence: band.pence, label: routeBandLabel(band) };
}

export interface FlexConfig {
  /** A discounted price is rounded to whole pounds; a tier with no discount keeps the quote's total. */
  roundToWholePounds: boolean;
  tiers: FlexTierRule[];
}

export interface FlexTierPrice {
  tier: FlexTier;
  discountBps: number;
  basePence: number;
  discountPence: number;
  totalPence: number;
  /** How the discount is shown: "−10% on labour"; empty at full price. */
  discountLabel: string;
  /** What a premium tier adds; 0 for every other tier. */
  premiumPence: number;
  /** How the premium is shown: "+20% on labour"; empty without one. */
  premiumLabel: string;
}

const wholePounds = (pence: number): number => Math.round(pence / 100) * 100;

/** How a tier's discount is shown to the customer. */
export function tierDiscountLabel(discountBps: number): string {
  if (discountBps <= 0) return '';
  const percent = discountBps / 100;
  return `\u2212${Number.isInteger(percent) ? percent : percent.toFixed(1)}% on labour`;
}

/** How a tier's premium is shown to the customer. */
export function tierPremiumLabel(premium: TierPremium | undefined): string {
  if (!premium) return '';
  if (premium.pullback) return 'Priority service premium';
  const percent = premium.labourBps / 100;
  return `+${Number.isInteger(percent) ? percent : percent.toFixed(1)}% on labour`;
}

/**
 * A premium on `labourPence`: its share of the labour, in whole pounds where the config rounds, held
 * at least `minPence` and at most `maxPence`. The least applies to work that is all materials too.
 */
export function tierPremiumPence(
  premium: TierPremium,
  labourPence: number,
  roundToWholePounds: boolean,
): number {
  const share = Math.round((Math.max(0, labourPence) * premium.labourBps) / 10_000);
  const rounded = roundToWholePounds ? wholePounds(share) : share;
  const full = Math.min(premium.maxPence, Math.max(premium.minPence, rounded));
  if (!premium.pullback) return full;
  const neutral = tierPremiumPence(premium.pullback.neutral, labourPence, roundToWholePounds);
  return neutral + Math.round(((full - neutral) * premium.pullback.scaleBps) / 10000);
}

/**
 * Each tier's price for a quote whose total is `totalPence`, of which `labourPence` is labour (its
 * share of the job's adjustments included). The explicit legacy `total` basis preserves the original
 * discounted-total rounding; the default discounts labour only.
 */
export function flexTierPrices(
  config: FlexConfig,
  totalPence: number,
  labourPence: number,
  discountBasis: 'labour' | 'total' = 'labour',
): FlexTierPrice[] {
  const base = totalPence;
  const labour = Math.min(Math.max(0, labourPence), Math.max(0, base));
  return config.tiers.map((rule) => {
    if (rule.premium) {
      const premiumPence = tierPremiumPence(rule.premium, labour, config.roundToWholePounds);
      return {
        tier: rule.tier,
        discountBps: 0,
        basePence: base,
        discountPence: 0,
        totalPence: base + premiumPence,
        discountLabel: '',
        premiumPence,
        premiumLabel: tierPremiumLabel(rule.premium),
      };
    }
    const off = Math.round((labour * rule.discountBps) / 10_000);
    const discounted =
      discountBasis === 'total' ? Math.round((base * (10_000 - rule.discountBps)) / 10_000) : base - off;
    // A tier that takes nothing off is the quote's own price, to the penny: Pick a Day at full price,
    // and any tier on lines that are all materials.
    const hasDiscount = discountBasis === 'total' ? rule.discountBps > 0 : off > 0;
    const rounded = hasDiscount && config.roundToWholePounds ? wholePounds(discounted) : discounted;
    const total = Math.max(0, rounded);
    return {
      tier: rule.tier,
      discountBps: rule.discountBps,
      basePence: base,
      discountPence: Math.max(0, base - total),
      totalPence: total,
      discountLabel: tierDiscountLabel(rule.discountBps),
      premiumPence: 0,
      premiumLabel: '',
    };
  });
}
