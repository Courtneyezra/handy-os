/**
 * What a customer's choice on a quote is charged as: the one working of it, for the quote page, the
 * checkout and whether Handy's price may be sold flexibly (`./flexible-sale`).
 */
import type { DiarySlot, FlexTier, PricedLine } from '@handy-os/contracts';
import type { BusinessScope } from '@handy-os/db';
import { CommercialEnvelopeError, priceStepDropPence } from '@handy-os/domain';
import { allocate, paymentPlan, pricedLinesOfQuote, sumPence } from '@handy-os/money';
import { assertCommercialSelection, CommercialScopeError } from './commercial-policy';
import { emergencyChargeLines } from './emergency-charge';
import {
  assertAcceptedCommercialEnvelope,
  flexConfigForPricing,
  flexOptionsOf,
  keptTierPrice,
  routeBanded,
  routeBandFor,
  type FlexOption,
} from './flex-options';
import { eveningFeeOf, type giftPayOf } from './pay';
import { instantFeeLinesOf, isFastTrackLine, workRate } from './picks';
import {
  customerContribution,
  quotePaymentTerms,
  QuoteEconomicsError,
  type EconomicsCommitment,
  type EconomicsGift,
} from './economics';
import { keptLinesPriced } from './price-writer';
import { letUsPickTopUpPence } from './lone-visit';
import { loadFlexConfig } from './quote-agent-settings';
import type { QuoteVersionView } from './quotes';
import { isServiceOptionLine, serviceOptionOfLine } from './service-options';

/** What a choice is charged as: priced lines that add up to what the customer pays, and what the tier took off or added. */
export interface ChargedChoice {
  lines: PricedLine[];
  discountPence: number;
  /** Priority's premium, on the labour lines; 0 at any other tier. */
  premiumPence: number;
  /** Pick a Day's route band for the day picked, on the labour lines; 0 otherwise. */
  routeBandPence: number;
  /** What the lone-visit charge lifted that band by, inside it; absent where nothing was lifted. */
  lonePence?: number;
  /** The evening visit's fee, the version's own, as its own line; absent or 0 for any other part of the day. */
  eveningPence?: number;
  /** The fast-track booking's own line, on Handy's instant price sold fast-track; absent or 0 otherwise. */
  fastTrackPence?: number;
  /** How many of `lines` are the work itself, which come first: the £50 step is taken off their labour. */
  workCount: number;
  /** Handy's possible top-up to the lone-visit floor, costed on a Let us pick; absent where the charge is off or the tier is another. */
  topUpPence?: number;
  /** What the £50 price step took off the labour so the total sits £1 under the step; set where the API applied it. */
  stepPence?: number;
}

/** The tier is not one the quote offers. */
export class TierUnavailableError extends Error {
  constructor(readonly tier: FlexTier) {
    super(`the quote offers no ${tier} tier`);
    this.name = 'TierUnavailableError';
  }
}

/** Pick a Day has route bands, and none for the day picked: the version does not offer that day. */
export class DayUnpricedError extends Error {
  constructor(readonly day: string | null) {
    super(`Pick a Day offers no band for ${day ?? 'no day'}`);
    this.name = 'DayUnpricedError';
  }
}

/** A welcome gift was chosen for a lone Pick a Day date: the gift is not offered on one, so his lone floor stays whole. */
export class GiftOnLoneDateError extends Error {
  constructor(readonly day: string | null) {
    super(`a welcome gift is not offered on the lone date ${day ?? ''}`);
    this.name = 'GiftOnLoneDateError';
  }
}

/** A tier's saving taken off the lines it discounts, shared by what each comes to. */
function lessTierDiscount(
  lines: readonly PricedLine[],
  option: Pick<FlexOption, 'discountBasis'>,
  discountPence: number,
): PricedLine[] {
  const off = allocate(
    discountPence,
    lines.map((line) => (option.discountBasis !== 'labour' || line.kind === 'labour' ? line.grossPence : 0)),
  );
  return lines.map((line, i) => ({ ...line, grossPence: line.grossPence - off[i]! }));
}

/**
 * The lines a choice is charged as: the `accepted` lines, at the tier's discount or premium (none for
 * a null tier), then the service options among them and Handy's own fee lines. Throws
 * `TierUnavailableError`, `DayUnpricedError`, and the commercial scope and envelope errors.
 */
export async function chargeQuoteChoice(
  scope: BusinessScope,
  version: QuoteVersionView,
  {
    accepted,
    tier,
    day,
    slot,
    gift,
  }: {
    accepted: readonly string[];
    tier: FlexTier | null;
    day?: string | null;
    slot?: DiarySlot | null;
    /** The welcome gift the customer chose: refused on a lone date. */
    gift?: Parameters<typeof giftPayOf>[0];
  },
): Promise<ChargedChoice> {
  assertCommercialSelection(version, accepted);
  // The lines kept, priced as if they were the whole quote (the price writer's figures).
  const kept = keptLinesPriced(version, accepted);
  const added = pricedLinesOfQuote(
    kept
      .filter(isServiceOptionLine)
      .map((line) => ({ ...line, option: serviceOptionOfLine(line) ?? undefined })),
  );
  const work = kept.filter((line) => !isServiceOptionLine(line));
  const emergency = emergencyChargeLines({ ...version, lines: work }, accepted);
  const lines = pricedLinesOfQuote(emergency ?? work);
  const charged = await chargeWork(
    scope,
    version,
    lines,
    tier,
    emergency !== null,
    day ?? null,
    Boolean(gift),
  );
  const option = flexOptionsOf(version.flexOptions)?.tiers.find((o) => o.tier === tier);
  const band = option && day ? routeBandFor(option, day) : null;
  assertAcceptedCommercialEnvelope(
    version.pricing,
    accepted,
    sumPence(charged.lines.map((line) => line.grossPence)),
    tier,
    band && band !== 'unpriced' ? band.kind : undefined,
  );
  // Fast-track: on Handy's instant price it is its own line on the work, after the envelope is
  // checked on the work alone.
  const fees = await instantFeeLinesOf(scope, version, charged.lines);
  // An evening costs the fee the version froze, as a line of its own at the work's VAT rate.
  const eveningPence = slot === 'evening' ? eveningFeeOf(version.pricing, tier) : 0;
  const evening: PricedLine[] =
    eveningPence > 0 && charged.lines.length > 0
      ? [{ category: 'evening_fee', kind: 'fee', grossPence: eveningPence, ...workRate(charged.lines) }]
      : [];
  const fastTrack = fees.find(isFastTrackLine);
  const topUpPence =
    tier === 'relax' && emergency === null
      ? await letUsPickTopUpPence(scope, version, kept, gift)
      : undefined;
  return {
    ...charged,
    ...(topUpPence === undefined ? {} : { topUpPence }),
    lines: [...charged.lines, ...added, ...fees, ...evening],
    workCount: charged.lines.length,
    ...(evening.length ? { eveningPence } : {}),
    ...(fastTrack ? { fastTrackPence: fastTrack.grossPence } : {}),
  };
}

/** A sum added to the labour: shared over the labour lines, or every line where none is labour. */
function onLabour(lines: PricedLine[], addPence: number): PricedLine[] {
  const weights = lines.map((line) => (line.kind === 'labour' ? line.grossPence : 0));
  const on = allocate(
    addPence,
    weights.some((w) => w > 0) ? weights : lines.map((line) => line.grossPence || 1),
  );
  return lines.map((line, i) => ({ ...line, grossPence: line.grossPence + on[i]! }));
}

/** The work's lines at the tier's discount or published premium, and Pick a Day's route band for the day. */
async function chargeWork(
  scope: BusinessScope,
  version: QuoteVersionView,
  lines: PricedLine[],
  tier: FlexTier | null,
  emergency: boolean,
  day: string | null,
  giftSelected: boolean,
): Promise<Omit<ChargedChoice, 'workCount'>> {
  const none = { discountPence: 0, premiumPence: 0, routeBandPence: 0 };
  if (tier === null) return { lines, ...none };
  const options = flexOptionsOf(version.flexOptions);
  const option = options?.tiers.find((o) => o.tier === tier);
  if (!options || !option) throw new TierUnavailableError(tier);
  if (emergency) return { lines, ...none };
  if (tier === 'pick_a_day' && routeBanded(option)) {
    // Pick a Day is at full price; the day's band, as the version stored it, is what it adds. With
    // no day picked yet (the page's price before the tap) it adds nothing.
    const band = day ? routeBandFor(option, day) : null;
    if (band === 'unpriced') throw new DayUnpricedError(day);
    if (giftSelected && band?.loneDate) throw new GiftOnLoneDateError(day);
    const routeBandPence = band?.pence ?? 0;
    return {
      lines: routeBandPence > 0 ? onLabour(lines, routeBandPence) : lines,
      ...none,
      routeBandPence,
      ...(band?.lonePence ? { lonePence: band.lonePence } : {}),
    };
  }
  const base = sumPence(lines.map((line) => line.grossPence));
  const labourPence = sumPence(lines.filter((line) => line.kind === 'labour').map((line) => line.grossPence));
  const { roundToWholePounds } = flexConfigForPricing(await loadFlexConfig(scope), version.pricing).config;
  const { discountPence, premiumPence } = keptTierPrice(
    options,
    option,
    base,
    labourPence,
    roundToWholePounds,
  );
  // The premium is on labour.
  if (premiumPence > 0) return { lines: onLabour(lines, premiumPence), ...none, premiumPence };
  if (discountPence === 0) return { lines, ...none };
  return { lines: lessTierDiscount(lines, option, discountPence), ...none, discountPence };
}

/**
 * The price card's £50 step on a choice's whole charge, extras and fees included: a total from a
 * step to £4 over it comes down to £1 under, taken off the work's labour (the first `workCount`
 * lines) so the lines still add up. The price stays exact where the labour cannot carry it or the
 * contribution floor would fail at the lower price, judged as a fresh price with the choice's gift
 * and extras.
 */
export async function steppedCharge(
  scope: BusinessScope,
  version: QuoteVersionView,
  accepted: readonly string[],
  lines: readonly PricedLine[],
  workCount: number,
  choice: {
    routeBandPence?: number;
    topUpPence?: number;
    gift?: EconomicsGift | null;
    /** The payment in progress: its price is honoured as agreed, so the stepped price is judged as that, not as fresh. */
    commitment?: EconomicsCommitment | null;
    extraLines?: Parameters<typeof customerContribution>[4]['extraLines'];
    /** Only asking whether the choice would pass: a committed price honoured is not recorded. */
    probe?: boolean;
  } = {},
): Promise<{ lines: PricedLine[]; stepPence: number }> {
  const exact = { lines: [...lines], stepPence: 0 };
  const dropPence = priceStepDropPence(sumPence(lines.map((line) => line.grossPence)));
  if (dropPence === 0) return exact;
  // Only a Let us pick with the charge on keeps its saved step; every other retry is judged as it always was.
  const saved = choice.topUpPence === undefined ? undefined : choice.commitment?.lines;
  const sameAsSaved = (candidate: readonly PricedLine[]) =>
    saved !== undefined &&
    saved.length === candidate.length &&
    saved.every(
      (line, i) =>
        line.category === candidate[i]!.category &&
        line.kind === candidate[i]!.kind &&
        line.grossPence === candidate[i]!.grossPence &&
        line.vatRateBps === candidate[i]!.vatRateBps,
    );
  // A payment in progress keeps the charge it saved: the unstepped lines where it did not take the step.
  if (sameAsSaved(lines)) return exact;
  const work = lines.slice(0, workCount);
  const labour = work.map((line) => (line.kind === 'labour' ? line.grossPence : 0));
  if (sumPence(labour) < dropPence) return exact;
  const off = allocate(dropPence, labour);
  const stepped = [
    ...work.map((line, i) => ({ ...line, grossPence: line.grossPence - off[i]! })),
    ...lines.slice(workCount),
  ];
  // Or the stepped lines where it did, without judging the step again under today's costs.
  if (sameAsSaved(stepped)) return { lines: stepped, stepPence: dropPence };
  try {
    for (const paymentOption of choice.commitment
      ? [choice.commitment.paymentOption]
      : (['deposit_then_balance', 'pay_in_full'] as const))
      await customerContribution(scope, version, accepted, stepped, {
        ...choice,
        paymentOption,
        strict: !choice.commitment,
      });
  } catch (error) {
    if (error instanceof QuoteEconomicsError) return exact;
    throw error;
  }
  return { lines: stepped, stepPence: dropPence };
}

export type ShownPrice = {
  /** Every line the page opens at, fee lines and the step included. */
  totalPence: number;
  depositPence: number;
};

/**
 * The total and deposit the quote page opens at: every line kept, no tier, no extras, with the £50
 * step. The link preview, the call offer and the desk's words say this price, so they never disagree
 * with the page. Where the charge cannot be worked (a requote is needed), the version's own figures.
 */
export async function shownPrice(scope: BusinessScope, version: QuoteVersionView): Promise<ShownPrice> {
  const own = { totalPence: version.totalPence, depositPence: version.depositPence ?? 0 };
  const accepted = version.lines.map((line) => line.lineKey);
  try {
    const charged = await chargeQuoteChoice(scope, version, { accepted, tier: null });
    const { lines } = await steppedCharge(scope, version, accepted, charged.lines, charged.workCount, {
      routeBandPence: charged.routeBandPence,
    });
    const terms = await quotePaymentTerms(scope, version.pricing);
    const totalPence = sumPence(lines.map((line) => line.grossPence));
    const depositPence = paymentPlan(lines, 'deposit_then_balance', terms).dueOnAcceptancePence;
    return { totalPence, depositPence };
  } catch (error) {
    if (
      error instanceof TierUnavailableError ||
      error instanceof QuoteEconomicsError ||
      error instanceof CommercialScopeError ||
      error instanceof CommercialEnvelopeError
    )
      return own;
    throw error;
  }
}
