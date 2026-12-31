/**
 * The Express page's choice of visit, as pure rules: what is chosen on arrival, what a tap on the
 * calendar does, what the API is asked to book, and the words and rows that describe it.
 *
 * Nothing here works out a price. Every amount is one the API answered (`QuotePageView`,
 * `QuoteChoicePrice`); this module only says which of them belongs to the choice. The one sum is
 * the "Save £x" on Let us pick, the difference of two prices the API answered.
 */
import {
  DATE_CHANGE_FREE_HOURS,
  arrivalWindowStartsIn,
  type ArrivalWindowStart,
  type DiarySlot,
  type FlexTier,
  type PaymentOption,
  type QuoteBookInstantRequest,
  type QuoteCheckoutRequest,
  type QuoteDayPreset,
  type QuotePageView,
  type ServiceOption,
} from '@handy-os/contracts';
import { priceStepDropPence } from '@handy-os/domain';
import { firstSlot, pounds, SLOT_LABELS } from '../format';

export type Quote = NonNullable<QuotePageView['quote']>;
export type Tier = Quote['dateTiers'][number];
export type TierDay = Tier['days'][number];
type PlainDay = QuotePageView['dates'][number];

/**
 * What the customer has chosen for the visit:
 *
 *   none      nothing yet: Book asks for a day first
 *   nearby    up to a few days the handyman is already nearby; he confirms one (the Flex tier)
 *   day       one exact day and part of it (Pick a Day, or the quote's one price where it has no tiers)
 *   priority  a day inside the next working day or 48 hours, at its published premium
 *   priority_48h  Priority on the instant price: the same promise and premium, with no day picked
 *   today     a part of today on the instant price, at Priority's price: the API's own offer
 *   relax     no day: one is picked later in its window (the Relax tier). On Handy's price it is
 *             "Let us pick", with the days she crossed out
 */
export type VisitChoice =
  | { kind: 'none' }
  | { kind: 'nearby'; days: string[] }
  | { kind: 'day'; day: string; slot: DiarySlot }
  | { kind: 'priority'; day: string; slot: DiarySlot }
  | { kind: 'priority_48h' }
  | { kind: 'today'; day: string; slot: DiarySlot }
  | { kind: 'relax'; notDays?: string[] };

const NONE: VisitChoice = { kind: 'none' };

export const tierNamed = (tiers: readonly Tier[], name: FlexTier): Tier | null =>
  tiers.find((tier) => tier.tier === name) ?? null;

/**
 * The date tier a choice books at. Null for no choice, and for a quote that offers no tiers. Today
 * is always Priority: the API sells today no other way.
 */
export function tierOfChoice(choice: VisitChoice, tiers: readonly Tier[]): FlexTier | null {
  if (choice.kind === 'today') return 'priority';
  if (!tiers.length) return null;
  switch (choice.kind) {
    case 'nearby':
      return 'flex';
    case 'day':
      return 'pick_a_day';
    case 'priority':
    case 'priority_48h':
      return 'priority';
    case 'relax':
      return 'relax';
    default:
      return null;
  }
}

/**
 * The tier whose price the page shows: the choice's own, or with nothing chosen the standard one
 * (Pick a Day), so the headline is never a discount the customer has not chosen.
 */
export function priceTierOf(choice: VisitChoice, tiers: readonly Tier[]): Tier | null {
  const chosen = tierOfChoice(choice, tiers);
  return (chosen ? tierNamed(tiers, chosen) : null) ?? tierNamed(tiers, 'pick_a_day') ?? tiers[0] ?? null;
}

/** Whether a tier costs more than the standard price: Priority's premium. Never a default. */
const costsExtra = (tier: Tier): boolean => (tier.premiumPence ?? 0) > 0;
/** A day's own movement on the standard price: its route band and its busy or quiet price. */
export const bandAdds = (band?: { pence: number; date?: { pence: number } } | null): number =>
  (band?.pence ?? 0) + (band?.date?.pence ?? 0);
/** Whether a day carries a charge or a movement the API alone totals: any band, or a busy or quiet price. */
export const bandAdjusts = (band?: { pence: number; date?: { pence: number } } | null): boolean =>
  (band?.pence ?? 0) > 0 || Boolean(band?.date);
/** Whether a day adds to the price by its route band or a busy price. Never a default. */
const dayCostsExtra = (day: TierDay): boolean =>
  bandAdds(day.band) > 0 || day.slots.every((slot) => slot === 'evening');

/**
 * The visit chosen on arrival (the handoff's section 2). `soonest_cheaper`: the nearest day the
 * handyman is nearby, which is the cheaper Flex price, then the first exact day that adds nothing.
 * `soonest_standard` asks for them the other way round. Failing both, nothing, and the page asks
 * for a day. Never Priority and never a day with a route band: this default pre-selects nothing
 * that costs extra, whatever a tier is marked as. The advised way (`advisedChoice`) may replace it.
 */
export function defaultChoice(
  tiers: readonly Tier[],
  dates: readonly PlainDay[],
  preset: QuoteDayPreset = 'soonest_cheaper',
): VisitChoice {
  const flex = tierNamed(tiers, 'flex');
  const nearest = flex?.days.map((day) => day.day).sort()[0];
  const cheaper: VisitChoice | null =
    flex && !costsExtra(flex) && nearest ? { kind: 'nearby', days: [nearest] } : null;
  const pick = tierNamed(tiers, 'pick_a_day');
  const free =
    pick && !costsExtra(pick)
      ? [...pick.days].sort((a, b) => a.day.localeCompare(b.day)).find((day) => !dayCostsExtra(day))
      : undefined;
  const standard: VisitChoice | null = free
    ? { kind: 'day', day: free.day, slot: firstSlot(free.slots) }
    : null;
  const first = preset === 'soonest_standard' ? (standard ?? cheaper) : (cheaper ?? standard);
  if (first) return first;
  const plain = dates.find((date) => date.slots.some((slot) => slot !== 'evening'));
  if (!tiers.length && plain) return { kind: 'day', day: plain.day, slot: firstSlot(plain.slots) };
  return NONE;
}

/** The days a kind of choice may be booked on, as the tiers (or the quote's own dates) stand. */
function daysFor(
  kind: 'day' | 'priority',
  tiers: readonly Tier[],
  dates: readonly PlainDay[],
): readonly (TierDay | PlainDay)[] {
  if (!tiers.length) return kind === 'day' ? dates : [];
  return tierNamed(tiers, kind === 'day' ? 'pick_a_day' : 'priority')?.days ?? [];
}

/**
 * The choice as it can still be booked: a day the diary no longer offers is dropped, and a part of
 * the day that has gone moves to one that is left. The same object when nothing changed.
 */
export function validChoice(
  choice: VisitChoice,
  tiers: readonly Tier[],
  dates: readonly PlainDay[],
): VisitChoice {
  switch (choice.kind) {
    case 'none':
    case 'priority_48h':
    case 'today':
      // The instant price's Priority and today are the API's own offers, and the page drops the
      // choice with them: the tiers' days never decide it.
      return choice;
    case 'relax':
      return tierNamed(tiers, 'relax') ? choice : NONE;
    case 'nearby': {
      const offered = new Set(tierNamed(tiers, 'flex')?.days.map((day) => day.day) ?? []);
      const kept = choice.days.filter((day) => offered.has(day));
      if (kept.length === choice.days.length) return choice;
      return kept.length ? { kind: 'nearby', days: kept } : NONE;
    }
    default: {
      const day = daysFor(choice.kind, tiers, dates).find((d) => d.day === choice.day);
      if (!day) return NONE;
      return day.slots.includes(choice.slot) ? choice : { ...choice, slot: firstSlot(day.slots) };
    }
  }
}

/**
 * Whether the quote offers the customer no day at all: no tier has one, or, for a quote without
 * tiers, its own dates are empty. The page then says so plainly instead of showing an empty picker.
 */
export function noDayOnOffer(tiers: readonly Tier[], dates: readonly PlainDay[]): boolean {
  return tiers.length ? tiers.every((tier) => tier.days.length === 0) : dates.length === 0;
}

/** What the page says when it has no day to offer. */
export const NO_DAY_WORDS = 'We have no dates to show online just now. Message us and we will find you one.';
/** What the customer's message to the business says when the page has no day to book. */
export const NO_DAY_MESSAGE =
  'Hi, I would like to book my quote but there are no dates online. Can you find me one?';

/** One cell of the two-week calendar. */
export interface CalendarDay {
  day: string;
  /** The handyman is nearby: the Flex price, and up to `maxDates` of them may be offered. */
  nearby: boolean;
  /** Bookable as an exact day, with its parts and what its route band adds. */
  standard: { slots: DiarySlot[]; bandPence: number } | null;
  /** The price the cell shows, from the tier the day would book at. Null for a day not on offer. */
  pricePence: number | null;
}

const DAY_MS = 86_400_000;
const at = (day: string) => new Date(`${day}T12:00:00Z`);
const iso = (date: Date) => date.toISOString().slice(0, 10);

/**
 * The calendar the expanded bar shows: whole weeks from the Monday of the first day on offer to
 * the last, each day marked nearby (Flex) or standard (Pick a Day, or the quote's own dates) with
 * the tier's price. A day that is both is nearby: the cheaper way to have it.
 */
export function calendarDays(tiers: readonly Tier[], dates: readonly PlainDay[]): CalendarDay[] {
  const flex = tierNamed(tiers, 'flex');
  const pick = tierNamed(tiers, 'pick_a_day');
  const nearby = new Map((flex?.days ?? []).map((day) => [day.day, day]));
  const standard = new Map<string, TierDay | PlainDay>(
    (tiers.length ? (pick?.days ?? []) : dates).map((day) => [day.day, day]),
  );
  const offered = [...nearby.keys(), ...standard.keys()].sort();
  const first = offered[0];
  const last = offered.at(-1);
  if (!first || !last) return [];
  const start = at(first);
  start.setUTCDate(start.getUTCDate() - ((start.getUTCDay() + 6) % 7));
  const weeks = Math.max(2, Math.ceil((at(last).getTime() - start.getTime() + DAY_MS) / (7 * DAY_MS)));
  return Array.from({ length: weeks * 7 }, (_, i) => {
    const day = iso(new Date(start.getTime() + i * DAY_MS));
    const exact = standard.get(day);
    const bandPence = exact && 'band' in exact ? bandAdds(exact.band) : 0;
    const isNearby = nearby.has(day);
    return {
      day,
      nearby: isNearby,
      standard: exact ? { slots: exact.slots, bandPence } : null,
      pricePence: isNearby
        ? flex!.totalPence
        : exact && pick
          ? 'totalPence' in exact && exact.totalPence !== undefined
            ? exact.totalPence
            : bandPence
              ? null
              : pick.totalPence
          : null,
    };
  });
}

/**
 * A tap on a calendar day. A nearby day joins or leaves the days offered (up to the tier's limit,
 * the oldest giving way); any other day becomes the one exact day, keeping the part of the day
 * already chosen where that day has it.
 */
export function tapDay(choice: VisitChoice, cell: CalendarDay, maxNearby: number): VisitChoice {
  if (cell.nearby) {
    const days = choice.kind === 'nearby' ? choice.days : [];
    if (days.includes(cell.day)) {
      const left = days.filter((day) => day !== cell.day);
      return left.length ? { kind: 'nearby', days: left } : NONE;
    }
    return { kind: 'nearby', days: [...days, cell.day].slice(-Math.max(1, maxNearby)) };
  }
  if (!cell.standard) return choice;
  const slot =
    choice.kind === 'day' && cell.standard.slots.includes(choice.slot)
      ? choice.slot
      : firstSlot(cell.standard.slots);
  return { kind: 'day', day: cell.day, slot };
}

/** The first day a tap may book without choosing the evening: one with a daytime part. */
export const firstDaytimeDay = <T extends { slots: readonly DiarySlot[] }>(
  days: readonly T[],
): T | undefined => days.find((day) => day.slots.some((slot) => slot !== 'evening'));

/**
 * The Priority day a customer can be put on without naming an evening, which costs extra: the first
 * with a daytime part. Undefined where Priority has only evenings, or none.
 */
export const priorityDaytimeDay = (tiers: readonly Tier[]) =>
  firstDaytimeDay(tierNamed(tiers, 'priority')?.days ?? []);

/** A day that can be booked only in the evening, which costs extra and so is tagged, never defaulted to. */
export const eveningOnly = (cell: CalendarDay): boolean =>
  !cell.nearby && Boolean(cell.standard) && cell.standard!.slots.every((slot) => slot === 'evening');

export interface ChoiceExtras {
  paymentOption: PaymentOption;
  declined: readonly string[];
  gift: string | null;
  options: readonly ServiceOption[];
  /** The two hours picked for the arrival window extra, when it is added. */
  arrivalWindow?: ArrivalWindowStart | null;
}

/** Whether the choice is a visit in the evening, Pick a day or Priority: the paid window is not sold with one. */
export const eveningVisitChosen = (choice: VisitChoice): boolean =>
  (choice.kind === 'day' || choice.kind === 'priority') && arrivalWindowStartsIn(choice.slot).length === 0;

/**
 * The paid arrival window needs a part of the day the customer picked (Pick a Day), and two hours
 * inside it. Null when the extra is not added or those hours are not there yet.
 */
export function windowFor(choice: VisitChoice, extras: ChoiceExtras): ArrivalWindowStart | null {
  const start = extras.arrivalWindow;
  return extras.options.includes('arrival_window') &&
    choice.kind === 'day' &&
    start &&
    arrivalWindowStartsIn(choice.slot).includes(start)
    ? start
    : null;
}

/**
 * What the API is asked to book for a choice. Null while nothing is chosen. Priority carries the
 * customer's express request to start inside the cancellation period, which the page takes before
 * this is ever built for it.
 */
export function checkoutRequestFor(
  choice: VisitChoice,
  tiers: readonly Tier[],
  extras: ChoiceExtras,
): (QuoteCheckoutRequest & Pick<QuoteBookInstantRequest, 'notDays'>) | null {
  if (choice.kind === 'none') return null;
  const tier = tierOfChoice(choice, tiers);
  return {
    paymentOption: extras.paymentOption,
    ...(tier ? { tier } : {}),
    ...(choice.kind === 'day' || choice.kind === 'priority' || choice.kind === 'today'
      ? { day: choice.day, slot: choice.slot }
      : {}),
    ...(choice.kind === 'nearby' ? { days: [...choice.days].sort() } : {}),
    ...(choice.kind === 'relax' && choice.notDays?.length ? { notDays: [...choice.notDays].sort() } : {}),
    ...(extras.declined.length ? { declined: [...extras.declined] } : {}),
    ...(extras.gift ? { gift: extras.gift } : {}),
    ...(extras.options.length ? { options: [...extras.options] } : {}),
    ...(windowFor(choice, extras) ? { arrivalWindow: windowFor(choice, extras)! } : {}),
  };
}

const WEEKDAY = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', weekday: 'short' });
const DATE = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', day: 'numeric' });
const MONTH = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', month: 'short' });
/** "Wed 14". */
export const shortDay = (day: string) => `${WEEKDAY.format(at(day))} ${DATE.format(at(day))}`;
/** "Wed 14 Oct". */
export const longDay = (day: string) => `${shortDay(day)} ${MONTH.format(at(day))}`;
export const weekdayOf = (day: string) => WEEKDAY.format(at(day));
export const dateOf = (day: string) => DATE.format(at(day));

/** The choice in the few words the collapsed bar has room for. */
export function choiceShort(choice: VisitChoice): string {
  switch (choice.kind) {
    case 'nearby':
      return [...choice.days].sort().map(shortDay).join(', ');
    case 'day':
      return shortDay(choice.day);
    case 'priority':
      return `Priority · ${shortDay(choice.day)}`;
    case 'priority_48h':
      return 'Within 48 hours';
    case 'today':
      return `Today · ${SLOT_LABELS[choice.slot].name.toLowerCase()}`;
    case 'relax':
      return 'We pick the day';
    default:
      return 'Pick a day';
  }
}

/** The choice in full, for the review sheet and the booked screen. */
export function choiceLong(choice: VisitChoice, handymanName: string | null): string {
  const who = handymanName ?? 'your handyman';
  switch (choice.kind) {
    case 'nearby':
      return choice.days.length === 1
        ? `${longDay(choice.days[0]!)} · ${who} confirms the time`
        : `${[...choice.days].sort().map(shortDay).join(', ')} · ${who} confirms one`;
    case 'day':
      return `${longDay(choice.day)} · ${SLOT_LABELS[choice.slot].name.toLowerCase()}, ${SLOT_LABELS[choice.slot].hours}`;
    case 'priority':
      return `Priority · ${longDay(choice.day)}, ${SLOT_LABELS[choice.slot].name.toLowerCase()}`;
    case 'priority_48h':
      return 'Priority · within 48 hours';
    case 'today':
      return `Today, ${longDay(choice.day)} · ${SLOT_LABELS[choice.slot].name.toLowerCase()}, ${SLOT_LABELS[choice.slot].hours}`;
    case 'relax':
      return 'We pick the day and tell you ahead';
    default:
      return 'No day picked yet';
  }
}

/** One row of the price as it is read back: a label and a signed amount in pence. */
export interface PriceRow {
  label: string;
  pence: number;
  /** A saving or a free item: shown in green. */
  good?: boolean;
  free?: boolean;
  /** Already a row of the job list (a job, a service option, the gift): the receipt does not repeat it. */
  listed?: boolean;
}

export interface PriceParts {
  /** The jobs the customer keeps, at the prices on their lines. */
  jobs: { count: number; pence: number };
  options: { label: string; pence: number; option?: ServiceOption; listed?: boolean }[];
  /** What the tier takes off, what Priority adds, and what the day's route band adds. */
  discountPence: number;
  premiumPence: number;
  routeBandPence: number;
  /** The day's busy (positive) or quiet (negative) price, and why, as the API priced it. */
  datePricePence?: number;
  dateReason?: string;
  /** What an evening visit adds, the quote's own fee. */
  eveningPence?: number;
  /** What the fast-track booking adds as its own line, on Handy's instant price sold fast-track. */
  fastTrackPence?: number;
  /** The retired fixed-price guarantee's own line: only a quote paid while it was charged still carries one. */
  fixedPriceCoverPence?: number;
  /** What the £50 price step took off, so the total sits just under it. */
  stepPence?: number;
  tierLabel: string | null;
  giftLabel: string | null;
}

/**
 * The £50 step where the API did not say it (a paid job, or a payment in progress whose price could not be read back): the rows add up to
 * a total exactly the step's drop below them. Any other gap is not the step, so it is none.
 */
export function impliedStepPence(rowsPence: number, totalPence: number): number {
  const drop = priceStepDropPence(rowsPence);
  return drop > 0 && rowsPence - totalPence === drop ? drop : 0;
}

export const FAST_TRACK_ROW = 'Fast-track booking';
/** Kept so a quote paid with the retired fixed-price guarantee still adds up to what it was charged. */
export const FIXED_PRICE_COVER_ROW = 'Fixed-price guarantee';
/** The rows the job list does not hold: the receipt shows them between the jobs and its total. */
export const receiptRows = (rows: readonly PriceRow[]): PriceRow[] => rows.filter((row) => !row.listed);

/**
 * The visit a payment in progress is for, as its rows are worded: its tier on the day held. The page
 * offers no choice while it is paid for, so this is never chosen, only read back.
 */
export function payingChoice(
  tier: FlexTier | null,
  held: { day: string; slot: DiarySlot },
  /** The API could not read the tier back: no way to book is named for a payment that was not read. */
  tierUnknown = false,
): VisitChoice {
  if (tierUnknown) return { kind: 'none' };
  switch (tier) {
    case 'relax':
      return { kind: 'relax' };
    case 'flex':
      return { kind: 'nearby', days: [held.day] };
    case 'priority':
      return { kind: 'priority', day: held.day, slot: held.slot };
    default:
      return { kind: 'day', day: held.day, slot: held.slot };
  }
}

export const EVENING_ROW = 'Evening visit';
export const isFeeRow = (row: PriceRow) =>
  row.label === FAST_TRACK_ROW || row.label === FIXED_PRICE_COVER_ROW || row.label === EVENING_ROW;

/** The rows the price is read back in, on the review sheet and in the wallet. Every amount is the API's. */
export function priceRows(parts: PriceParts, choice: VisitChoice): PriceRow[] {
  const rows: PriceRow[] = [
    {
      label: `${parts.jobs.count} job${parts.jobs.count === 1 ? '' : 's'}, standard price`,
      pence: parts.jobs.pence,
      listed: true,
    },
    ...parts.options.map((option) => ({
      label: option.label,
      pence: option.pence,
      ...(option.listed ? { listed: true } : {}),
    })),
  ];
  if (parts.discountPence > 0)
    rows.push({
      label: choice.kind === 'relax' ? 'Let us pick saving' : 'Flexible day saving',
      pence: -parts.discountPence,
      good: true,
    });
  if (parts.premiumPence > 0) rows.push({ label: parts.tierLabel ?? 'Priority', pence: parts.premiumPence });
  if (parts.routeBandPence > 0)
    rows.push({
      label: choice.kind === 'day' ? 'Your chosen day' : 'Travel charge on the cheapest day',
      pence: parts.routeBandPence,
    });
  if ((parts.datePricePence ?? 0) !== 0)
    rows.push({
      label: parts.dateReason ?? (parts.datePricePence! > 0 ? 'A busy day' : 'A quiet day'),
      pence: parts.datePricePence!,
      ...(parts.datePricePence! < 0 ? { good: true } : {}),
    });
  if ((parts.eveningPence ?? 0) > 0) rows.push({ label: EVENING_ROW, pence: parts.eveningPence! });
  if ((parts.fastTrackPence ?? 0) > 0) rows.push({ label: FAST_TRACK_ROW, pence: parts.fastTrackPence! });
  if ((parts.fixedPriceCoverPence ?? 0) > 0)
    rows.push({ label: FIXED_PRICE_COVER_ROW, pence: parts.fixedPriceCoverPence! });
  if ((parts.stepPence ?? 0) > 0)
    rows.push({ label: 'Rounded down for you', pence: -parts.stepPence!, good: true });
  if (parts.giftLabel)
    rows.push({ label: `${parts.giftLabel} · welcome gift`, pence: 0, good: true, free: true, listed: true });
  return rows;
}

/**
 * The three ways to book, on the price card: the way a choice belongs to. Nothing chosen is Pick a
 * day, the way the page arrives on.
 */
export type WayId = 'relax' | 'day' | 'priority';

export const WAY_NAMES: Record<WayId, string> = {
  relax: 'Let us pick',
  day: 'Pick a day',
  priority: 'Priority',
};

export function wayOfChoice(choice: VisitChoice): WayId {
  switch (choice.kind) {
    case 'relax':
      return 'relax';
    case 'priority':
    case 'priority_48h':
    case 'today':
      return 'priority';
    default:
      return 'day';
  }
}

export interface Way {
  id: WayId;
  /** The choice a tap on the way makes. */
  choice: VisitChoice;
  /** The way's price: the chosen visit's own when it is the way chosen, else the API's for the way. Null while priced. */
  pricePence: number | null;
  /** What Let us pick takes off the Pick a day price. */
  savePence: number;
  /**
   * Priority with no day in its reach: the earliest day the diary has instead. The box is shown
   * greyed, "Full until" that day, and a tap on it books nothing.
   */
  fullUntil?: string;
  /** Priority on dates that are all evenings: the fee its price is before, since no day can be booked at the base alone. */
  eveningOnlyPence?: number;
}

/** Handy's own Priority and Let us pick, where the instant price is the page's. */
export interface WayOffers {
  priorityPence: number | null;
  flexible: { totalPence: number } | null;
}

/**
 * The ways the quote can be booked, in the order Let us pick, Pick a day, Priority, each priced by
 * the API. A way the quote cannot book is left out, and fewer than two leaves no choice to show.
 * `dateTiers` is the quote's own tiers, which say what is on offer; `tiers` are as priced now, empty
 * while the API is pricing, so a way's price shows as unknown then and its place stays.
 */
export function waysToBook(input: {
  choice: VisitChoice;
  standard: VisitChoice;
  dateTiers: readonly Tier[];
  tiers: readonly Tier[];
  duePence: number | null;
  offers: WayOffers | null;
  /** This job is sold no Priority at all (`wayAdvice`), so none is shown as full either. */
  priorityWithheld?: boolean;
  /** The frozen evening fee, where the quote offers evenings. */
  eveningPriorityFeePence?: number | null;
}): Way[] {
  const { choice, standard, dateTiers, tiers, duePence, offers, priorityWithheld } = input;
  const chosen = wayOfChoice(choice);
  const relaxOn = offers ? Boolean(offers.flexible) : Boolean(tierNamed(dateTiers, 'relax'));
  const priorityDay = offers ? null : priorityDaytimeDay(dateTiers);
  // Priority on dates that are all evenings is still on offer: it is chosen by naming an evening, so
  // the way stays, with no daytime day for a tap to pick.
  const priorityOn = offers
    ? offers.priorityPence !== null
    : Boolean(priorityDay) || Boolean(tierNamed(dateTiers, 'priority')?.days.length);
  const dayOn = dateTiers.some((tier) => tier.tier === 'pick_a_day' || tier.tier === 'flex');
  // Every way is priced where its tap books it: the tier of its own choice in the tiers as priced
  // now, the source of the bar's due. The instant offers only say which ways exist, since they leave
  // out the extras the tiers carry.
  const tierPrice = (id: WayId, wayChoice: VisitChoice): number | null =>
    (id === 'day'
      ? priceTierOf(wayChoice, tiers)
      : tierNamed(tiers, tierOfChoice(wayChoice, tiers) ?? 'relax')
    )?.totalPence ?? null;
  const priceOf = (id: WayId, wayChoice: VisitChoice) =>
    chosen === id ? duePence : tierPrice(id, wayChoice);
  const relaxChoice: VisitChoice = { kind: 'relax' };
  const relaxPrice = priceOf('relax', relaxChoice);
  // Saved against the Pick a day price the card shows, so the two figures on it agree.
  const dayPrice = priceOf('day', standard);
  const ways: Way[] = [];
  if (relaxOn)
    ways.push({
      id: 'relax',
      choice: relaxChoice,
      pricePence: relaxPrice,
      savePence: relaxPrice !== null && dayPrice !== null ? Math.max(0, dayPrice - relaxPrice) : 0,
    });
  if (dayOn) ways.push({ id: 'day', choice: standard, pricePence: dayPrice, savePence: 0 });
  if (priorityOn) {
    const choice: VisitChoice = offers
      ? { kind: 'priority_48h' }
      : priorityDay
        ? { kind: 'priority', day: priorityDay.day, slot: firstSlot(priorityDay.slots) }
        : { kind: 'none' };
    // With no daytime day there is no choice to price it by: before an evening is named it is
    // Priority's own price, before the fee; once one is, it is the price of that visit, the fee in.
    const pricePence =
      choice.kind === 'none'
        ? chosen === 'priority'
          ? duePence
          : (tierNamed(tiers, 'priority')?.totalPence ?? null)
        : priceOf('priority', choice);
    const eveningOnlyPence =
      choice.kind === 'none' && chosen !== 'priority' && input.eveningPriorityFeePence
        ? input.eveningPriorityFeePence
        : undefined;
    ways.push({
      id: 'priority',
      choice,
      pricePence,
      savePence: 0,
      ...(eveningOnlyPence ? { eveningOnlyPence } : {}),
    });
  }
  if (ways.length < 2) return [];
  // Priority is the page's dearest way and leaving it out when the diary is full hides what the
  // customer could have had: it stays, greyed, until the day the diary opens.
  const opens = dayOn
    ? dateTiers
        .filter((tier) => tier.tier === 'pick_a_day' || tier.tier === 'flex')
        .flatMap((tier) => tier.days.map((d) => d.day))
        .sort()[0]
    : undefined;
  if (!priorityOn && !priorityWithheld && opens)
    ways.push({ id: 'priority', choice: { kind: 'none' }, pricePence: null, savePence: 0, fullUntil: opens });
  return ways;
}

type Advice = NonNullable<QuotePageView['wayAdvice']>;
const ADVISED: Record<Advice['recommend'], WayId> = {
  let_us_pick: 'relax',
  pick_a_day: 'day',
  priority: 'priority',
};

/** The way marked Recommended: the advised one while it can be booked, else Pick a day. */
export function recommendedWayId(advice: Advice | undefined, ways: readonly Way[]): WayId {
  const id = advice ? ADVISED[advice.recommend] : 'day';
  return ways.some((way) => way.id === id && !way.fullUntil) ? id : 'day';
}

/**
 * The choice the page opens on for the advised way, from what can be booked now: Priority for a
 * customer who needs the soonest day, Let us pick for one watching the price. Null leaves the page's
 * ordinary default (`defaultChoice`), as does an advised way nobody can take.
 */
export function advisedChoice(
  advice: Advice | undefined,
  dateTiers: readonly Tier[],
  offers: WayOffers | null,
): VisitChoice | null {
  if (advice?.recommend === 'priority') {
    if (offers) return offers.priorityPence !== null ? { kind: 'priority_48h' } : null;
    // The evening costs extra, so a Priority day with only an evening is never opened on.
    const day = priorityDaytimeDay(dateTiers);
    return day ? { kind: 'priority', day: day.day, slot: firstSlot(day.slots) } : null;
  }
  if (advice?.recommend === 'let_us_pick')
    return (offers ? offers.flexible : tierNamed(dateTiers, 'relax')) ? { kind: 'relax' } : null;
  return null;
}

/** The few words under a way's name. */
export function wayNote(
  id: WayId,
  relax: { through: string } | { windowDays: number } | null,
  fullUntil?: string,
  /** The quote offers evenings, so Let us pick says it is daytime. */
  daytime = false,
): string {
  if (id === 'relax' && daytime) return `${wayNote(id, relax)}, daytime`;
  if (id === 'priority' && fullUntil) return `Full until ${longDay(fullUntil)}`;
  if (id === 'day') return 'You choose the date';
  if (id === 'priority') return 'Within 48 hours';
  if (relax && 'through' in relax) return `We pick a day up to ${longDay(relax.through)}`;
  return relax && 'windowDays' in relax ? `We pick a day within ${relax.windowDays} days` : 'We pick the day';
}

/**
 * What happens once the customer books, for the choice made: the deposit or the full payment, what
 * becomes of the day, and the free move. Today is booked the same day, so it has no move to offer.
 */
export function stepsAfterBooking(input: {
  choice: VisitChoice;
  who: string | null;
  todayPence: number | null;
  paymentOption: PaymentOption;
  /** How far ahead Let us pick tells the day: the business's own on a tier, else the standing 48. */
  noticeHours: number;
}): string[] {
  const { choice, paymentOption, todayPence, noticeHours } = input;
  const who = input.who ?? 'Your handyman';
  const pay =
    todayPence === null
      ? 'Pay to secure your visit'
      : paymentOption === 'pay_in_full'
        ? `Pay ${pounds(todayPence)} in full today to secure your visit`
        : `Pay ${pounds(todayPence)} today to secure your visit`;
  const day = ((): string => {
    switch (choice.kind) {
      case 'day':
        return `${who} is booked for ${longDay(choice.day)}`;
      case 'nearby':
        return choice.days.length === 1
          ? `${who} confirms the time on ${longDay(choice.days[0]!)}`
          : `${who} confirms one of the days you chose`;
      case 'priority':
        return `${who} is booked for ${longDay(choice.day)}`;
      case 'priority_48h':
        return `${who} is booked within 48 hours`;
      case 'today':
        return `${who} is booked for today`;
      case 'relax':
        return `We tell you the day at least ${noticeHours} hours before`;
      default:
        return 'Choose a day and your handyman is booked for it';
    }
  })();
  return [
    pay,
    day,
    ...(choice.kind === 'today' ? [] : [`Move it free up to ${DATE_CHANGE_FREE_HOURS} hours before`]),
  ];
}
