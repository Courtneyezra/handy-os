/**
 * The handyman's pay for a set of priced lines, plus what a receipt cost him. One reckoning for a
 * stored version and for an edit that is only previewed.
 *
 * A version priced at Handy's price card keeps the handyman's own rate card (`pricing.payRateCard`):
 * his pay is his hourly rate on the time the customer kept, in whole pounds (call C5a, 22 Oct 2026).
 * The customer's price, its discounts and its VAT never move it. A version with no hourly card keeps
 * the pay tiers it was priced with (`pricing.payTiers`, the old app's EVE pay): each line the larger
 * of his tier's share of its labour price and his tier's hourly floor, the job at least his visit
 * minimum, before any customer discount. Any other version pays his share of the labour net of VAT,
 * as before. Either way he keeps Pick a Day's route band the booking charged,
 * net of its VAT (`pricing.dateRouteChosen`; the captain's Q1 of 27 Oct 2026, "handyman keeps premium").
 *
 * A handyman's own price on record (`pricing.ownPrice`, made before they were retired) moved the
 * labour by what he set it above or below Handy's, so his share and his tiers are taken of the labour
 * as he priced it.
 * An hourly card is not a share of a price, so it pays as it always did.
 */
import {
  handymanPayPence,
  labourAtRate,
  OWN_TIMES_MOVE_PAY,
  roundToWholePounds,
  tierLinePay,
  tierPay,
  vatWithin,
  welcomeGiftPayPence,
  type PayTiersConfig,
} from '@handy-os/domain';
import { z } from 'zod';
import type { PayRule, WelcomeGiftGrant } from '@handy-os/contracts';
import { PayTiersSchema } from './quote-agent-settings';
import type { QuoteVersionView } from './quotes';

const PayRateCard = z.object({ hourlyPence: z.number().int().positive() });

/** What a handyman's own price did to a version: Handy's price it was measured from, and each line's move. */
export const OwnPriceRecord = z.object({
  handyVersionId: z.string(),
  handyPricePence: z.number().int().nonnegative(),
  lineDeltas: z.record(z.string(), z.number().int()),
  /** What his own changes to the materials did to the price, in whole pounds. Absent when he changed none. */
  materialsDeltaPence: z.number().int().optional(),
  /**
   * Handy's time on each line whose time he replaced with his own (the Feed's send, 24 Nov 2026), by
   * line key. Absent when he sent no times. His pay is reckoned on these, not on his own times
   * (`OWN_TIMES_MOVE_PAY`).
   */
  handyMinutes: z.record(z.string(), z.number().int().nonnegative()).optional(),
});
export type OwnPriceRecord = z.infer<typeof OwnPriceRecord>;

/** A version's own-price record; null on a version at Handy's price. */
export function ownPriceOf(pricing: unknown): OwnPriceRecord | null {
  const parsed = OwnPriceRecord.safeParse((pricing as { ownPrice?: unknown } | null)?.ownPrice);
  return parsed.success ? parsed.data : null;
}

/**
 * The lines as his pay is reckoned on them: the labour as the handyman priced it (his own price's
 * move on each, none at Handy's price), and the time as Handy had it. On a version whose lines carry
 * his own times, the time his pay is worked from is still Handy's (`ownPrice.handyMinutes`), so an
 * hourly pay card or a tier's hourly floor pays what it paid on Handy's time.
 */
export function labourAsPriced<L extends { lineKey: string; labourPence: number; minutes?: number }>(
  pricing: unknown,
  lines: readonly L[],
): L[] {
  const own = ownPriceOf(pricing);
  if (!own) return [...lines];
  return lines.map((line) => {
    const handyMinutes = OWN_TIMES_MOVE_PAY ? undefined : own.handyMinutes?.[line.lineKey];
    return {
      ...line,
      labourPence: line.labourPence + (own.lineDeltas[line.lineKey] ?? 0),
      ...(handyMinutes !== undefined && line.minutes !== undefined ? { minutes: handyMinutes } : {}),
    };
  });
}

/** Pick a Day's route band a booking charged, as the version's price record keeps it for his pay. */
export interface DateRouteChosen {
  day: string;
  band: 'nearby' | 'worked' | 'new_day' | 'new_day_far';
  bandPence: number;
  /** The VAT inside the band, at the work's own rate: Handy's as the seller, never his pay. */
  vatPence: number;
  /** What a visit alone on the day added to reach the lone-visit floor, inside `bandPence`; absent when nothing was. */
  lonePence?: number;
}

const DateRouteChosenSchema = z
  .object({
    day: z.iso.date(),
    band: z.enum(['nearby', 'worked', 'new_day', 'new_day_far']),
    bandPence: z.number().int().min(0),
    vatPence: z.number().int().min(0),
    lonePence: z.number().int().min(1).optional(),
  })
  .refine((c) => c.vatPence <= c.bandPence);

/** The route band a version's booking charged, from its price record; null when none was. */
export function dateRouteChosenOf(pricing: unknown): DateRouteChosen | null {
  const parsed = DateRouteChosenSchema.safeParse(
    (pricing as { dateRouteChosen?: unknown } | null)?.dateRouteChosen,
  );
  return parsed.success ? parsed.data : null;
}

/** What an evening visit charged on a booking, as the version's price record keeps it for his pay. */
export interface EveningChosen {
  feePence: number;
  /** The VAT inside the fee, at the work's own rate: Handy's as the seller, never his pay. */
  vatPence: number;
}

const EveningChosenSchema = z
  .object({ feePence: z.number().int().min(1), vatPence: z.number().int().min(0) })
  .refine((c) => c.vatPence <= c.feePence);

/** The evening fee a booking charged, from its price record; null when it was not an evening. */
export function eveningChosenOf(pricing: unknown): EveningChosen | null {
  const parsed = EveningChosenSchema.safeParse(
    (pricing as { eveningChosen?: unknown } | null)?.eveningChosen,
  );
  return parsed.success ? parsed.data : null;
}

/**
 * What an evening visit costs over a daytime one, as the version froze it when it was written, so the
 * customer reading it never moves a price. A version written before it was kept charges nothing.
 */
export function eveningFeeOf(pricing: unknown, tier?: string | null): number {
  const frozen = pricing as { eveningFeePence?: unknown; eveningPriorityFeePence?: unknown } | null;
  const whole = (value: unknown) =>
    typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null;
  // A Priority fee frozen at £0 stays £0; only a version written before it was kept (no number) charges its one fee.
  const priority = tier === 'priority' ? whole(frozen?.eveningPriorityFeePence) : null;
  return priority ?? whole(frozen?.eveningFeePence) ?? 0;
}

/**
 * What moving a paid booking between daytime and evening costs or gives back (the captain, 6 Dec 2026:
 * a moved booking may switch, and the evening fee is charged or refunded). Going to an evening
 * charges the version's frozen fee; leaving one gives back what the booking was charged.
 */
export function eveningMoveOf(
  pricing: unknown,
  move: { toEvening: boolean },
): { chargePence: number; refundPence: number } {
  const chosen = eveningChosenOf(pricing);
  if (move.toEvening)
    return chosen
      ? { chargePence: 0, refundPence: 0 }
      : { chargePence: eveningFeeOf(pricing), refundPence: 0 };
  return { chargePence: 0, refundPence: chosen?.feePence ?? 0 };
}

/**
 * What the route band and the evening fee a booking charged add to his pay: all of each, net of its
 * VAT (the captain, 6 Dec 2026: an evening costs more, paid to the handyman). The fee is the one the booking's
 * version froze, so a quote priced at an older default keeps its own.
 */
export function dateRoutePayPence(pricing: unknown): number {
  const chosen = dateRouteChosenOf(pricing);
  const evening = eveningChosenOf(pricing);
  return (
    (chosen ? chosen.bandPence - chosen.vatPence : 0) + (evening ? evening.feePence - evening.vatPence : 0)
  );
}

/** The handyman's rate card a version pays him at; null when it pays a share of the labour. */
export function payRateCardOf(pricing: unknown): { hourlyPence: number } | null {
  const parsed = PayRateCard.safeParse((pricing as { payRateCard?: unknown } | null)?.payRateCard);
  return parsed.success ? parsed.data : null;
}

/** The pay tiers a version pays him by; null when it pays an hourly card or a share of the labour. */
export function payTiersOf(pricing: unknown): PayTiersConfig | null {
  if (payRateCardOf(pricing)) return null;
  const parsed = PayTiersSchema.safeParse((pricing as { payTiers?: unknown } | null)?.payTiers);
  return parsed.success ? parsed.data : null;
}

export interface PayTierLine {
  category: string;
  /** The line's labour as priced, with the VAT inside it, before any customer discount. */
  labourPence: number;
  vatRateBps: number;
  minutes: number;
  allowanceMinutes?: number;
  materials: PayLine['materials'];
}

/** His pay by the tiers: the job's tier pay in whole pounds, plus his receipts. */
export function payAtTiers(lines: readonly PayTierLine[], tiers: PayTiersConfig): number {
  return (
    tierPay(
      lines.map((line) => ({
        category: line.category,
        labourPence: line.labourPence,
        vatPence: vatWithin(line.labourPence, line.vatRateBps),
        minutes: line.minutes + (line.allowanceMinutes ?? 0),
      })),
      tiers,
    ).payPence + receiptCostOf(lines)
  );
}

export interface PayTimeLine {
  minutes: number;
  allowanceMinutes?: number;
  materials: PayLine['materials'];
}

/** His pay at his own rate card: his hourly rate on the lines' time, in whole pounds, plus his receipts. */
export function payAtRateCard(lines: readonly PayTimeLine[], card: { hourlyPence: number }): number {
  const labour = lines.reduce(
    (sum, line) => sum + labourAtRate(line.minutes + (line.allowanceMinutes ?? 0), card.hourlyPence),
    0,
  );
  return roundToWholePounds(labour) + receiptCostOf(lines);
}

function receiptCostOf(lines: ReadonlyArray<{ materials: PayLine['materials'] }>): number {
  return lines.reduce(
    (sum, line) =>
      sum +
      line.materials.reduce(
        (materials, material) =>
          materials + (material.receiptDocumentId ? material.unitCostPence * material.quantity : 0),
        0,
      ),
    0,
  );
}

export interface PayLine {
  /** The line's labour as priced, with the VAT inside it. */
  labourPence: number;
  vatRateBps: number;
  materials: ReadonlyArray<{
    quantity: number;
    unitCostPence: number;
    receiptDocumentId?: string | null;
  }>;
}

export function handymanPayOf(lines: readonly PayLine[], sharePercent: number): number {
  const labourPence = lines.reduce((sum, line) => sum + line.labourPence, 0);
  const vatPence = lines.reduce((sum, line) => sum + vatWithin(line.labourPence, line.vatRateBps), 0);
  return handymanPayPence({ labourPence, vatPence, sharePercent, receiptCostPence: receiptCostOf(lines) });
}

/** His pay for a stored quote version: the lines the customer did not decline (WP7, PRD requirement 20), and the route band the booking charged. */
export function payOf(version: QuoteVersionView, sharePercent: number): number {
  const kept = labourAsPriced(
    version.pricing,
    version.lines.filter((line) => line.status !== 'declined'),
  );
  const card = payRateCardOf(version.pricing);
  const band = dateRoutePayPence(version.pricing);
  if (card) return payAtRateCard(kept, card) + band;
  const tiers = payTiersOf(version.pricing);
  if (tiers) return payAtTiers(kept, tiers) + band;
  return handymanPayOf(kept, labourShareOf(version, sharePercent)) + band;
}

export function labourShareOf(
  version: Pick<QuoteVersionView, 'pricing' | 'approvedBy'>,
  sharePercent: number,
): number {
  const snapshot = (version.pricing as { handymanLabourSharePercent?: unknown }).handymanLabourSharePercent;
  if (version.approvedBy !== null) {
    if (typeof snapshot !== 'number' || !Number.isInteger(snapshot) || snapshot < 0 || snapshot > 100)
      throw new TypeError('approved quote has no valid labour-share snapshot');
    return snapshot;
  }
  return sharePercent;
}

export function giftPayOf(
  gift:
    | (Pick<WelcomeGiftGrant, 'minutes' | 'listPricePence' | 'vatPence' | 'handymanPayBps'> & {
        /** The gift's category, for its pay tier; the fallback tier when it is not known. */
        category?: string;
      })
    | null
    | undefined,
  sharePercent: number,
  card: { hourlyPence: number } | null,
  tiers: PayTiersConfig | null = null,
): number {
  if (!gift) return 0;
  if (card)
    return roundToWholePounds(
      (payAtRateCard([{ minutes: gift.minutes, materials: [] }], card) * gift.handymanPayBps) / 10_000,
    );
  // By the tiers a gift is a line of the visit: his tier's share of its list price or his floor on
  // its time, with no visit minimum of its own.
  if (tiers)
    return roundToWholePounds(
      (tierLinePay(
        {
          category: gift.category ?? '',
          labourPence: gift.listPricePence,
          vatPence: gift.vatPence,
          minutes: gift.minutes,
        },
        tiers,
      ).payPence *
        gift.handymanPayBps) /
        10_000,
    );
  return welcomeGiftPayPence({ ...gift, sharePercent, payBps: gift.handymanPayBps });
}

/** A kept line as the work pay reads it: what the customer is charged and the time, never a receipt. */
export type WorkPayLine = Omit<PayTierLine, 'materials'> & { lineKey: string };

/**
 * The labour part of his work pay, by the pricing record's own rule (hourly card, tiers, or a share of
 * the labour): the lines the customer keeps, with no receipts (repaid at cost at sign-off) and no
 * route band. The one reckoning behind agreed pay and the lone-visit floor.
 */
export function labourPayOf(pricing: unknown, sharePercent: number, lines: readonly WorkPayLine[]): number {
  const kept = labourAsPriced(pricing, lines).map((line) => ({ ...line, materials: [] }));
  const card = payRateCardOf(pricing);
  if (card) return payAtRateCard(kept, card);
  const tiers = payTiersOf(pricing);
  if (tiers) return payAtTiers(kept, tiers);
  return handymanPayOf(kept, sharePercent);
}

/** His work pay on a version: labour without receipts or the version's stored band, plus gift pay. */
export interface WorkPay {
  labourPence: number;
  giftPence: number;
  payRule: PayRule;
  payRuleVersion: number;
}

/**
 * Work pay on a version, or null when its price record names no pay rule. The route band is left out
 * on purpose: it is a charge of its own, kept beside this (`dateRoutePayPence`).
 */
export function workPayOfVersion(
  version: QuoteVersionView,
  gift: Parameters<typeof giftPayOf>[0] = null,
): WorkPay | null {
  const card = payRateCardOf(version.pricing);
  const tiers = payTiersOf(version.pricing);
  const share = (version.pricing as { handymanLabourSharePercent?: unknown } | undefined)
    ?.handymanLabourSharePercent;
  if (!card && !tiers && typeof share !== 'number') return null;
  const labourPence = labourPayOf(
    version.pricing,
    typeof share === 'number' ? share : 0,
    version.lines.filter((line) => line.status !== 'declined'),
  );
  if (card)
    return { labourPence, giftPence: giftPayOf(gift, 0, card), payRule: 'rate_card', payRuleVersion: 0 };
  if (tiers)
    return {
      labourPence,
      giftPence: giftPayOf(gift, 0, null, tiers),
      payRule: 'tiers',
      payRuleVersion: tiers.version,
    };
  return {
    labourPence,
    giftPence: giftPayOf(gift, share as number, null),
    payRule: 'share',
    payRuleVersion: 0,
  };
}
