/**
 * Customer picks, the pricing side (the founder's decision of 21 Nov 2026).
 *
 *   guideRangeOf          Handy's price for a job, the band either side of it
 *                         (`quoting.price_band_percent`), and the handyman's pay at Handy's price
 *   listOwnPrices         the handymen's own prices standing on a job (`proposeOwnPrice` writes them)
 *   instantPriceOf        whether Handy's price is sold at once as the first available handyman, and why
 *   judgeInstantPrice     record the quote agent's verdict on the job's scope (the draft calls it)
 *   overrideInstantPrice  Ben's decision for one job, instant or guide only, or cleared
 *   setFastTrackOnce      fix the job's fast-track premium, once, when it is first sold at once with
 *                         fast-track on
 *   fastTrackOf           the job's fast-track premium, or none
 *   fastTrackLineOf       the fast-track booking as its own charged line, on Handy's instant price only
 *   setFixedPriceCoverOnce fix the job's fixed-price guarantee, once, when it is first sold at once on
 *                         a scope the quote agent was unsure of
 *   fixedPriceCoverLineOf the guarantee as its own charged line, on Handy's instant price only
 *   instantFeeLinesOf     both fee lines Handy's instant price carries on top of the work
 *   instantFastTrackPrice what the customer pays booking Handy's price now, with its deposit
 *
 * Fast-track (the founder's decision of 22 Nov 2026): on a job sold fast-track Handy's instant
 * price carries a premium for booking now, charged as its own line (`fast_track_fee`, a fee: never
 * the handyman's labour, so his pay stays his share of the base price). The handymen's own-price
 * band stays round the base price, so waiting usually saves.
 *
 * Handy AI always bookable (the founder's decision of 22 Nov 2026): every judged job is sold at once.
 * The verdict now decides whether it is "check first": on a scope the quote agent was unsure of, the
 * price carries the fixed-price guarantee as its own line (`fixed_price_cover_fee`, a fee: never the
 * handyman's labour), `quoting.fixed_price_cover_percent` of Handy's price (15% unless set) to the
 * nearest pound, and the job's photos are checked before a handyman goes. The handymen's band stays
 * round the base price. Ben's override still wins: guide only means no instant price, instant means
 * Handy's base price with no check. A job not judged yet stays to the guide range.
 *
 * The verdict and Ben's override sit on the quote row, each against the scope version it was made
 * on: a new scope is not judged until its own draft is, and Ben's word on the old scope lapses with
 * it. The agent's words for Ben are kept on the row, never in the event.
 */
import {
  isUuid,
  type Actor,
  type InstantPriceReason,
  type PricedLine,
  INSTANT_JUDGED_REASONS,
} from '@handy-os/contracts';
import { appendEvent, schema, type BusinessScope } from '@handy-os/db';
import {
  fastTrackPremiumPence,
  judgeInstantPrice as judgeScope,
  priceBand,
  type InstantJudgedReason,
} from '@handy-os/domain';
import { paymentPlan, pricedLinesOfQuote, sumPence } from '@handy-os/money';
import { and, asc, eq, inArray, or, sql } from 'drizzle-orm';
import { quotePaymentTerms } from './economics';
import { jobMaterialsOf, materialsMarkupBpsOf, type JobMaterialsLine } from './job-materials';
import { ownPriceOf, payOf } from './pay';
import { PICKS_APPROVER } from './price-writer';
import {
  loadFastTrackConfig,
  loadFixedPriceCoverPercent,
  loadPriceBandPercent,
} from './quote-agent-settings';
import { loadQuoteVersion, partsAsTimed, type QuoteVersionView } from './quotes';
import { reviewOf } from './review';
import { loadPricingSettings } from './settings';

const { jobs, quotes, quoteVersions } = schema;

/** The job's quote id and the version carrying Handy's price now (draft or approved). */
async function handyVersionOf(scope: BusinessScope, jobId: string) {
  if (!isUuid(jobId)) return null;
  const [row] = await scope.tx
    .select({ quoteId: quotes.id, versionId: quoteVersions.id })
    .from(quotes)
    .innerJoin(
      quoteVersions,
      and(eq(quoteVersions.businessId, quotes.businessId), eq(quoteVersions.quoteId, quotes.id)),
    )
    .where(
      and(
        eq(quotes.businessId, scope.businessId),
        eq(quotes.jobId, jobId),
        inArray(quoteVersions.status, ['draft', 'approved']),
      ),
    );
  return row ?? null;
}

export interface GuideRange {
  /** The version that carries Handy's price. */
  versionId: string;
  /** Handy's price: what the customer pays booking the first available handyman. */
  handyPricePence: number;
  /** The guide range, which is also the band a handyman's own price must sit in. Whole pounds, inclusive. */
  lowPence: number;
  highPence: number;
  bandPercent: number;
  /** A handyman's pay at Handy's price: the usual pay share of it. */
  handyPayPence: number;
  /** The materials Handy's price allows for, line by line, at cost, and the mark-up they are charged at. */
  materials: JobMaterialsLine[];
  materialsMarkupBps: number;
  /**
   * What a price is suggested from when a handyman sets his own times (`ownLabourPencePerMinute`):
   * the labour in Handy's price (everything that is not materials, the figure the band moves),
   * Handy's minutes over the parts as sold, and how many parts there are for his times to cover,
   * either-or options included.
   */
  labour: { pence: number; minutes: number; parts: number };
}

/** Handy's price for the job and the band either side of it; null while the job has no price. */
export async function guideRangeOf(scope: BusinessScope, jobId: string): Promise<GuideRange | null> {
  const found = await handyVersionOf(scope, jobId);
  const version = found ? await loadQuoteVersion(scope, found.versionId) : null;
  if (!version || version.totalPence <= 0) return null;
  const bandPercent = await loadPriceBandPercent(scope);
  const { settings } = await loadPricingSettings(scope);
  // The band is on labour only: the materials in Handy's price do not move with it.
  const band = priceBand(version.totalPence, bandPercent, version.materialsPence);
  const sold = version.lines.filter((line) => line.status !== 'declined');
  return {
    labour: {
      pence: version.totalPence - Math.min(version.materialsPence, version.totalPence),
      minutes: sold.reduce((sum, line) => sum + line.minutes, 0),
      parts: partsAsTimed(version.lines, version.alternatives).length,
    },
    versionId: version.id,
    handyPricePence: version.totalPence,
    lowPence: band.lowPence,
    highPence: band.highPence,
    bandPercent,
    handyPayPence: payOf(version, settings.handymanLabourSharePercent),
    materials: jobMaterialsOf(version),
    materialsMarkupBps: materialsMarkupBpsOf(version.pricing, settings.materialsMarginPercent),
  };
}

export interface OwnPriceView {
  versionId: string;
  handymanPartyId: string;
  totalPence: number;
  depositPence: number;
  /** His pay at his own price. */
  payPence: number;
  createdAt: Date;
}

/** The handymen's own prices standing on a job, oldest first. */
export async function listOwnPrices(scope: BusinessScope, jobId: string): Promise<OwnPriceView[]> {
  if (!isUuid(jobId)) return [];
  const rows = await scope.tx
    .select({ id: quoteVersions.id })
    .from(quoteVersions)
    .innerJoin(
      quotes,
      and(eq(quotes.businessId, quoteVersions.businessId), eq(quotes.id, quoteVersions.quoteId)),
    )
    .where(
      and(
        eq(quoteVersions.businessId, scope.businessId),
        eq(quotes.jobId, jobId),
        eq(quoteVersions.status, 'proposed'),
      ),
    )
    .orderBy(asc(quoteVersions.createdAt), asc(quoteVersions.versionNo));
  const { settings } = await loadPricingSettings(scope);
  const out: OwnPriceView[] = [];
  for (const row of rows) {
    const version = await loadQuoteVersion(scope, row.id);
    if (!version?.pricedFor) continue;
    out.push({
      versionId: version.id,
      handymanPartyId: version.pricedFor.slice('party:'.length),
      totalPence: version.totalPence,
      depositPence: version.depositPence,
      payPence: payOf(version, settings.handymanLabourSharePercent),
      createdAt: version.createdAt,
    });
  }
  return out;
}

export interface InstantPrice {
  /** Sell Handy's price now, as the first available handyman. Otherwise the guide range and named offers only. */
  instant: boolean;
  /**
   * Sold at once on a scope the quote agent was unsure of, with no override from Ben: at the top of the
   * guide range, and the job's photos are checked before a handyman goes.
   */
  checkFirst: boolean;
  reason: InstantPriceReason;
  /** The quote agent's words for Ben on its verdict. Never shown to the customer. */
  note: string | null;
  /** Ben, when his override decides it. */
  overriddenBy: Actor | null;
  /** The scope version the answer is for. */
  scopeVersion: number;
}

/** Whether the job's quote is sold at Handy's price at once, and why. */
export async function instantPriceOf(scope: BusinessScope, jobId: string): Promise<InstantPrice> {
  const [row] = isUuid(jobId)
    ? await scope.tx
        .select({
          scopeVersion: jobs.scopeVersion,
          judged: quotes.instantJudged,
          reason: quotes.instantReason,
          note: quotes.instantNote,
          judgedScope: quotes.instantScopeVersion,
          override: quotes.instantOverride,
          overrideBy: quotes.instantOverrideBy,
          overrideScope: quotes.instantOverrideScopeVersion,
        })
        .from(jobs)
        .leftJoin(quotes, and(eq(quotes.businessId, jobs.businessId), eq(quotes.jobId, jobs.id)))
        .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)))
    : [];
  if (!row)
    return {
      instant: false,
      checkFirst: false,
      reason: 'not_judged',
      note: null,
      overriddenBy: null,
      scopeVersion: 0,
    };
  const judged = row.judged !== null && row.judgedScope === row.scopeVersion;
  const note = judged ? row.note : null;
  if (row.override !== null && row.overrideScope === row.scopeVersion)
    return {
      instant: row.override,
      checkFirst: false,
      reason: row.override ? 'ben_instant' : 'ben_guide',
      note,
      overriddenBy: row.overrideBy as Actor,
      scopeVersion: row.scopeVersion,
    };
  if (!judged)
    return {
      instant: false,
      checkFirst: false,
      reason: 'not_judged',
      note: null,
      overriddenBy: null,
      scopeVersion: row.scopeVersion,
    };
  // Judged: sold at once whatever the verdict; an unsure one is checked first.
  return {
    instant: true,
    checkFirst: !row.judged,
    reason: row.reason!,
    note,
    overriddenBy: null,
    scopeVersion: row.scopeVersion,
  };
}

export interface InstantJudgementInput {
  quoteId: string;
  jobId: string;
  scopeVersion: number;
  /** The quote agent's verdict on the scope. */
  modelConfident: boolean;
  /** Its reason, in its words, for Ben. */
  note: string | null;
  lineConfidences: readonly number[];
  openQuestionImpacts: ReadonlyArray<'high' | 'medium' | 'low'>;
  by: Actor;
  /** What makes a retry the same judgement: the draft's attempt. */
  attemptKey: string;
  now?: Date;
}

/**
 * Record the verdict on the job's scope: the model's, which the rule may only take instant away from.
 * Either way the job is now sold at once: a confident verdict at Handy's price, an unsure one checked
 * first with the fixed-price guarantee on top, its guarantee fixed on the job.
 */
export async function judgeInstantPrice(
  scope: BusinessScope,
  input: InstantJudgementInput,
): Promise<{ instant: boolean; reason: InstantJudgedReason }> {
  const verdict = judgeScope(input);
  if (!INSTANT_JUDGED_REASONS.includes(verdict.reason)) throw new RangeError('an unknown verdict');
  await scope.tx
    .update(quotes)
    .set({
      instantJudged: verdict.instant,
      instantReason: verdict.reason,
      instantNote: input.note?.trim().slice(0, 300) || null,
      instantScopeVersion: input.scopeVersion,
    })
    .where(and(eq(quotes.businessId, scope.businessId), eq(quotes.id, input.quoteId)));
  await appendEvent(scope, {
    type: 'quote.instant_price_judged',
    actor: input.by,
    subjectId: input.quoteId,
    payload: { scopeVersion: input.scopeVersion, instant: verdict.instant, reason: verdict.reason },
    idempotencyKey: `quote.instant_price_judged:${input.attemptKey}`,
    occurredAt: input.now,
    jobId: input.jobId,
  });
  const sale = { quoteId: input.quoteId, jobId: input.jobId, by: input.by, now: input.now };
  await setFastTrackOnce(scope, sale);
  if (!verdict.instant) await setFixedPriceCoverOnce(scope, sale);
  return verdict;
}

export class NoQuoteToOverrideError extends Error {
  constructor(readonly jobId: string) {
    super(`job ${jobId} has no quote whose instant price Ben could decide`);
    this.name = 'NoQuoteToOverrideError';
  }
}

/**
 * Ben decides for one job: `true` sells Handy's price at once whatever the verdict, `false` keeps it
 * to the guide range and named offers, `null` hands it back to the verdict. It stands for the scope
 * the job has now. The caller checks Ben may (the desk's capability).
 */
export async function overrideInstantPrice(
  scope: BusinessScope,
  input: { jobId: string; instant: boolean | null; by: Actor },
  now: Date = new Date(),
): Promise<InstantPrice> {
  const [row] = isUuid(input.jobId)
    ? await scope.tx
        .select({ quoteId: quotes.id, scopeVersion: jobs.scopeVersion })
        .from(quotes)
        .innerJoin(jobs, and(eq(jobs.businessId, quotes.businessId), eq(jobs.id, quotes.jobId)))
        .where(and(eq(quotes.businessId, scope.businessId), eq(quotes.jobId, input.jobId)))
        .for('update')
    : [];
  if (!row) throw new NoQuoteToOverrideError(input.jobId);
  const set =
    input.instant === null
      ? {
          instantOverride: null,
          instantOverrideBy: null,
          instantOverrideAt: null,
          instantOverrideScopeVersion: null,
        }
      : {
          instantOverride: input.instant,
          instantOverrideBy: input.by,
          instantOverrideAt: now,
          instantOverrideScopeVersion: row.scopeVersion,
        };
  await scope.tx
    .update(quotes)
    .set(set)
    .where(and(eq(quotes.businessId, scope.businessId), eq(quotes.id, row.quoteId)));
  await appendEvent(scope, {
    type: 'quote.instant_price_overridden',
    actor: input.by,
    subjectId: row.quoteId,
    payload: { scopeVersion: row.scopeVersion, instant: input.instant },
    idempotencyKey: `quote.instant_price_overridden:${row.quoteId}:${now.toISOString()}`,
    occurredAt: now,
    jobId: input.jobId,
  });
  const sale = { quoteId: row.quoteId, jobId: input.jobId, by: input.by, now };
  if (input.instant === true) await setFastTrackOnce(scope, sale);
  const answer = await instantPriceOf(scope, input.jobId);
  // Handed back to an unsure verdict: sold checked first, its guarantee fixed if it never was.
  if (answer.checkFirst) await setFixedPriceCoverOnce(scope, sale);
  return answer;
}

// ---------------------------------------------------------------- fast-track

export interface FastTrack {
  /** The premium, in basis points of the base price, fixed when the job was first sold at once. */
  premiumBps: number;
}

/**
 * Sell the job fast-track, at the premium the setting gives, the first time Handy's price is sold at
 * once while fast-track is on. Set once: a job sold fast-track keeps its premium whatever the setting
 * says later, and a job first sold at once while it was off is never made fast-track, so a price
 * never moves between visits. Answers the job's fast-track, or null.
 */
export async function setFastTrackOnce(
  scope: BusinessScope,
  input: { quoteId: string; jobId: string; by: Actor; now?: Date },
): Promise<FastTrack | null> {
  const [row] = await scope.tx
    .select({ premiumBps: quotes.fastTrackPremiumBps, judged: quotes.instantJudged })
    .from(quotes)
    .where(and(eq(quotes.businessId, scope.businessId), eq(quotes.id, input.quoteId)))
    .for('update');
  if (!row) return null;
  if (row.premiumBps !== null) return { premiumBps: row.premiumBps };
  const config = await loadFastTrackConfig(scope);
  if (config.mode !== 'on') return null;
  // Only the first time it is sold at once: a job on sale at its price before fast-track was on keeps
  // that price. The caller has just recorded this sale, so an earlier one is a second such event. Every
  // verdict is a sale (an unsure one is sold checked first); of Ben's overrides, only instant is.
  const sales = await scope.tx
    .select({ id: schema.events.id })
    .from(schema.events)
    .where(
      and(
        eq(schema.events.businessId, scope.businessId),
        eq(schema.events.subjectId, input.quoteId),
        or(
          eq(schema.events.type, 'quote.instant_price_judged'),
          and(
            eq(schema.events.type, 'quote.instant_price_overridden'),
            sql`${schema.events.payload}->>'instant' = 'true'`,
          ),
        ),
      ),
    )
    .limit(2);
  if (sales.length > 1) return null;
  await scope.tx
    .update(quotes)
    .set({ fastTrackPremiumBps: config.premiumBps })
    .where(and(eq(quotes.businessId, scope.businessId), eq(quotes.id, input.quoteId)));
  await appendEvent(scope, {
    type: 'quote.fast_track_set',
    actor: input.by,
    subjectId: input.quoteId,
    payload: { premiumBps: config.premiumBps },
    idempotencyKey: `quote.fast_track_set:${input.quoteId}`,
    occurredAt: input.now,
    jobId: input.jobId,
  });
  return { premiumBps: config.premiumBps };
}

/** The job's fast-track premium, or null when it is not sold fast-track. */
export async function fastTrackOf(scope: BusinessScope, jobId: string): Promise<FastTrack | null> {
  if (!isUuid(jobId)) return null;
  const [row] = await scope.tx
    .select({ premiumBps: quotes.fastTrackPremiumBps })
    .from(quotes)
    .where(and(eq(quotes.businessId, scope.businessId), eq(quotes.jobId, jobId)));
  return row?.premiumBps != null ? { premiumBps: row.premiumBps } : null;
}

/** The fast-track booking's own charged line. */
export const isFastTrackLine = (line: Pick<PricedLine, 'category'>): boolean =>
  line.category === 'fast_track_fee';

/** The fixed-price guarantee's own charged line. */
export const isFixedPriceCoverLine = (line: Pick<PricedLine, 'category'>): boolean =>
  line.category === 'fixed_price_cover_fee';

/** A fee Handy's instant price carries on top of the work: fast-track or the fixed-price guarantee. */
export const isInstantFeeLine = (line: Pick<PricedLine, 'category'>): boolean =>
  isFastTrackLine(line) || isFixedPriceCoverLine(line);

/** Whether the version is Handy's own price as customer picks sells it: approved by nobody but the system. */
const isHandysOwnPrice = (version: Pick<QuoteVersionView, 'approvedBy'>): boolean =>
  version.approvedBy === null || version.approvedBy === PICKS_APPROVER;

/** Who a customer who asks is told priced a version. */
export type QuotePricedBy = 'system' | 'own_price' | 'person';

/**
 * Who the customer may be told priced a version: the system alone, the handyman as their own price, or
 * a handyman or the operator who approved it, which passing a held price counts as. Null where none of
 * those is true to say: a price the operator wrote by hand (the system records that approval itself,
 * so its approver cannot tell), one brought from the old app, or a handyman's own price that somebody
 * else changed.
 */
export function quotePricedBy(
  version: Pick<QuoteVersionView, 'approvedBy' | 'pricedFor' | 'pricing'>,
): QuotePricedBy | null {
  const { approvedBy, pricedFor, pricing } = version;
  if (!approvedBy) return null;
  if (ownPriceOf(pricing)) return approvedBy === pricedFor ? 'own_price' : null;
  const marks = pricing as { manualPreviewKey?: unknown; imported?: unknown } | null;
  if (marks?.manualPreviewKey || marks?.imported) return null;
  // The system records the approval of a price a person passed (`releaseHeldPrice`).
  return approvedBy.startsWith('party:') || reviewOf(pricing)?.releasedBy ? 'person' : 'system';
}

/** The work's VAT rate: the highest of its lines. */
const workRate = (work: readonly PricedLine[]): Pick<PricedLine, 'vatRate' | 'vatRateBps'> => {
  const top = work.reduce((top, line) => (line.vatRateBps > top.vatRateBps ? line : top), work[0]!);
  return { vatRate: top.vatRate, vatRateBps: top.vatRateBps };
};

/**
 * The fast-track booking as its own line, on the work's charged lines: the job's premium on what the
 * work comes to, at the work's VAT rate (the highest of its lines). Null unless the version is Handy's
 * own price sold at once (approved by nobody but customer picks, the job instant) and the job is sold
 * fast-track with a premium. A handyman's own price, or a price a person approved, never has one.
 */
export async function fastTrackLineOf(
  scope: BusinessScope,
  version: Pick<QuoteVersionView, 'jobId' | 'approvedBy'>,
  workLines: readonly PricedLine[],
): Promise<PricedLine | null> {
  const work = workLines.filter((line) => !isInstantFeeLine(line));
  if (!isHandysOwnPrice(version) || work.length === 0) return null;
  const fast = await fastTrackOf(scope, version.jobId);
  if (!fast || fast.premiumBps === 0) return null;
  if (!(await instantPriceOf(scope, version.jobId)).instant) return null;
  const premium = fastTrackPremiumPence(sumPence(work.map((line) => line.grossPence)), fast.premiumBps);
  if (premium === 0) return null;
  return { category: 'fast_track_fee', kind: 'fee', grossPence: premium, ...workRate(work) };
}

// ---------------------------------------------------------------- the fixed-price guarantee

/** The guarantee on Handy's price at a whole percent: to the nearest pound, a half pound up. */
export const fixedPriceCoverPence = (handyPricePence: number, percent: number): number =>
  Math.round((handyPricePence * percent) / 100 / 100) * 100;

/**
 * Fix the job's fixed-price guarantee the first time it is sold at once on a scope the quote agent was
 * unsure of: `quoting.fixed_price_cover_percent` of Handy's price as they stand now, to the nearest
 * pound. Set once, so the price
 * never moves between visits. Answers the guarantee in pence, or null when the job has no price yet.
 */
export async function setFixedPriceCoverOnce(
  scope: BusinessScope,
  input: { quoteId: string; jobId: string; by: Actor; now?: Date },
): Promise<number | null> {
  const [row] = await scope.tx
    .select({ coverPence: quotes.fixedPriceCoverPence })
    .from(quotes)
    .where(and(eq(quotes.businessId, scope.businessId), eq(quotes.id, input.quoteId)))
    .for('update');
  if (!row) return null;
  if (row.coverPence !== null) return row.coverPence;
  const range = await guideRangeOf(scope, input.jobId);
  if (!range) return null;
  const coverPence = fixedPriceCoverPence(range.handyPricePence, await loadFixedPriceCoverPercent(scope));
  await scope.tx
    .update(quotes)
    .set({ fixedPriceCoverPence: coverPence })
    .where(and(eq(quotes.businessId, scope.businessId), eq(quotes.id, input.quoteId)));
  await appendEvent(scope, {
    type: 'quote.fixed_price_cover_set',
    actor: input.by,
    subjectId: input.quoteId,
    payload: { coverPence },
    idempotencyKey: `quote.fixed_price_cover_set:${input.quoteId}`,
    occurredAt: input.now,
    jobId: input.jobId,
  });
  return coverPence;
}

/** The job's fixed-price guarantee in pence as it was fixed, or null when it never was. */
export async function fixedPriceCoverOf(scope: BusinessScope, jobId: string): Promise<number | null> {
  if (!isUuid(jobId)) return null;
  const [row] = await scope.tx
    .select({ coverPence: quotes.fixedPriceCoverPence })
    .from(quotes)
    .where(and(eq(quotes.businessId, scope.businessId), eq(quotes.jobId, jobId)));
  return row?.coverPence ?? null;
}

/**
 * The fixed-price guarantee as its own line, on the work's charged lines, at the work's VAT rate. Null
 * unless the version is Handy's own price sold at once checked first (an unsure verdict Ben has not
 * overridden) with a guarantee above nothing. A handyman's own price, or a price a person approved,
 * never has one; nor does Handy's base price when Ben sells it at once himself.
 */
export async function fixedPriceCoverLineOf(
  scope: BusinessScope,
  version: Pick<QuoteVersionView, 'jobId' | 'approvedBy'>,
  workLines: readonly PricedLine[],
): Promise<PricedLine | null> {
  const work = workLines.filter((line) => !isInstantFeeLine(line));
  if (!isHandysOwnPrice(version) || work.length === 0) return null;
  if (!(await instantPriceOf(scope, version.jobId)).checkFirst) return null;
  const cover = await fixedPriceCoverOf(scope, version.jobId);
  if (!cover) return null;
  return { category: 'fixed_price_cover_fee', kind: 'fee', grossPence: cover, ...workRate(work) };
}

/** The fee lines Handy's instant price carries on top of the work: fast-track, then the guarantee. */
export async function instantFeeLinesOf(
  scope: BusinessScope,
  version: Pick<QuoteVersionView, 'jobId' | 'approvedBy'>,
  workLines: readonly PricedLine[],
): Promise<PricedLine[]> {
  const fast = await fastTrackLineOf(scope, version, workLines);
  const cover = await fixedPriceCoverLineOf(scope, version, workLines);
  return [...(fast ? [fast] : []), ...(cover ? [cover] : [])];
}

export interface InstantFastTrackPrice {
  /**
   * What booking Handy's price now costs: the base price, the premium where it is sold fast-track, and
   * the fixed-price guarantee where it is sold checked first.
   */
  totalPence: number;
  depositPence: number;
  /** The premium inside `totalPence`: null when it is not sold fast-track. */
  premiumPence: number | null;
  /** The fixed-price guarantee inside `totalPence`: null when it is not sold checked first. */
  coverPence: number | null;
}

/**
 * What the customer pays booking Handy's price now, on every line of the version: the base price and
 * each fee's own line (fast-track, the guarantee), with the deposit those lines take; with neither,
 * the version's own total and deposit.
 */
export async function instantFastTrackPrice(
  scope: BusinessScope,
  version: QuoteVersionView,
): Promise<InstantFastTrackPrice> {
  const base = {
    totalPence: version.totalPence,
    depositPence: version.depositPence,
    premiumPence: null,
    coverPence: null,
  };
  const work = pricedLinesOfQuote(version.lines.filter((line) => line.status !== 'declined'));
  const fees = await instantFeeLinesOf(scope, version, work);
  if (!fees.length) return base;
  const terms = await quotePaymentTerms(scope, version.pricing);
  const plan = paymentPlan([...work, ...fees], 'deposit_then_balance', terms);
  return {
    totalPence: version.totalPence + sumPence(fees.map((fee) => fee.grossPence)),
    depositPence: plan.dueOnAcceptancePence,
    premiumPence: fees.find(isFastTrackLine)?.grossPence ?? null,
    coverPence: fees.find(isFixedPriceCoverLine)?.grossPence ?? null,
  };
}
