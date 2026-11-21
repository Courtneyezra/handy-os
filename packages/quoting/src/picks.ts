/**
 * Customer picks, the pricing side (the founder's decision of 21 Nov 2026).
 *
 *   guideRangeOf          Handy's price for a job, the band either side of it
 *                         (`quoting.price_band_percent`), and the handyman's pay at Handy's price
 *   listOwnPrices         the handymen's own prices standing on a job (`proposeOwnPrice` writes them)
 *   instantPriceOf        whether Handy's price is sold at once as the first available handyman, and why
 *   judgeInstantPrice     record the quote agent's verdict on the job's scope (the draft calls it)
 *   overrideInstantPrice  Ben's decision for one job, instant or guide only, or cleared
 *
 * The verdict and Ben's override sit on the quote row, each against the scope version it was made
 * on: a new scope is not judged until its own draft is, and Ben's word on the old scope lapses with
 * it. The agent's words for Ben are kept on the row, never in the event.
 */
import { isUuid, type Actor, type InstantPriceReason, INSTANT_JUDGED_REASONS } from '@handy-os/contracts';
import { appendEvent, schema, type BusinessScope } from '@handy-os/db';
import { judgeInstantPrice as judgeScope, priceBand, type InstantJudgedReason } from '@handy-os/domain';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { payOf } from './pay';
import { loadPriceBandPercent } from './quote-agent-settings';
import { loadQuoteVersion } from './quotes';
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
}

/** Handy's price for the job and the band either side of it; null while the job has no price. */
export async function guideRangeOf(scope: BusinessScope, jobId: string): Promise<GuideRange | null> {
  const found = await handyVersionOf(scope, jobId);
  const version = found ? await loadQuoteVersion(scope, found.versionId) : null;
  if (!version || version.totalPence <= 0) return null;
  const bandPercent = await loadPriceBandPercent(scope);
  const { settings } = await loadPricingSettings(scope);
  const band = priceBand(version.totalPence, bandPercent);
  return {
    versionId: version.id,
    handyPricePence: version.totalPence,
    lowPence: band.lowPence,
    highPence: band.highPence,
    bandPercent,
    handyPayPence: payOf(version, settings.handymanLabourSharePercent),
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
  if (!row) return { instant: false, reason: 'not_judged', note: null, overriddenBy: null, scopeVersion: 0 };
  const judged = row.judged !== null && row.judgedScope === row.scopeVersion;
  const note = judged ? row.note : null;
  if (row.override !== null && row.overrideScope === row.scopeVersion)
    return {
      instant: row.override,
      reason: row.override ? 'ben_instant' : 'ben_guide',
      note,
      overriddenBy: row.overrideBy as Actor,
      scopeVersion: row.scopeVersion,
    };
  if (!judged)
    return {
      instant: false,
      reason: 'not_judged',
      note: null,
      overriddenBy: null,
      scopeVersion: row.scopeVersion,
    };
  return {
    instant: row.judged!,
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

/** Record the verdict on the job's scope: the model's, which the rule may only take instant away from. */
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
  return instantPriceOf(scope, input.jobId);
}
