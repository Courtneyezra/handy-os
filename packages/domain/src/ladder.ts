/**
 * The autonomy ladder's arithmetic (EVALS.md sections 5 and 8; PRD.md section 10): an action's
 * agreement rate, unedited rate, edit rate and approval time over the decisions in a window, per
 * segment; whether promotion to auto holds (unedited 90% over the last 100 consecutive reviewed
 * cases, no high-severity failure among them); and whether a regression makes demotion due.
 *
 * Pure: the decisions come from the decision log (`readLadderDecisions` in @handy-os/desk), and the
 * harness reads the same functions through @handy-os/evals. One implementation for both.
 */

/** A verdict on a logged decision; `unreviewed` until a person judged it. */
export type LadderVerdict = 'approved' | 'edited' | 'rejected' | 'unreviewed';

/** What the ladder reads of one decision. */
export interface LadderDecision {
  caseId: string;
  action: string;
  /** The segment the ladder reads per: a job category, a channel, or null. */
  segment: string | null;
  decidedAt: string;
  verdict: LadderVerdict;
  reviewedAt: string | null;
  /** A reviewer marked the failure high severity: one in the window blocks promotion. */
  highSeverity: boolean;
}

export interface LadderMetrics {
  action: string;
  segment: string | null;
  decisions: number;
  reviewed: number;
  /** Approved or edited, over reviewed: the share a human agreed with. */
  agreementRate: number | null;
  /** Approved over reviewed: the unedited rate the promotion threshold reads. */
  uneditedRate: number | null;
  editRate: number | null;
  rejectRate: number | null;
  /** Median minutes from decision to review. */
  approvalMinutesMedian: number | null;
  highSeverityFailures: number;
}

const median = (xs: number[]): number | null => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
};

/** The ladder's metrics for one action, over the decisions in a window, per segment when given. */
export function ladderMetrics(
  decisions: readonly LadderDecision[],
  o: { action: string; segment?: string | null; since?: Date },
): LadderMetrics {
  const inWindow = decisions.filter(
    (d) =>
      d.action === o.action &&
      (o.segment === undefined || d.segment === o.segment) &&
      (!o.since || Date.parse(d.decidedAt) >= o.since.getTime()),
  );
  const reviewed = inWindow.filter((d) => d.verdict !== 'unreviewed');
  const count = (v: LadderVerdict) => reviewed.filter((d) => d.verdict === v).length;
  const over = (n: number) => (reviewed.length ? n / reviewed.length : null);
  return {
    action: o.action,
    segment: o.segment ?? null,
    decisions: inWindow.length,
    reviewed: reviewed.length,
    agreementRate: over(count('approved') + count('edited')),
    uneditedRate: over(count('approved')),
    editRate: over(count('edited')),
    rejectRate: over(count('rejected')),
    approvalMinutesMedian: median(
      reviewed.map((d) => (Date.parse(d.reviewedAt!) - Date.parse(d.decidedAt)) / 60_000),
    ),
    highSeverityFailures: inWindow.filter((d) => d.highSeverity).length,
  };
}

export const PROMOTION = { uneditedRate: 0.9, consecutiveReviewed: 100 } as const;

/**
 * Promotion to auto holds when the last `consecutiveReviewed` reviewed cases of the action in
 * the segment were unedited at or above the rate, with no high-severity failure among them.
 * A null segment pools every named job category: the same threshold over the last cases of the
 * action wherever in a category they fell, for an action too rare in any one category to reach it.
 * A decision with no category is not a job category and neither counts nor blocks. `reviewedCases` is the count toward the window, at most `window` once it is full.
 */
export function promotionHolds(
  decisions: readonly LadderDecision[],
  o: { action: string; segment: string | null; consecutiveReviewed?: number },
): {
  holds: boolean;
  reason: string;
  reviewedCases: number;
  window: number;
} {
  const window = o.consecutiveReviewed ?? PROMOTION.consecutiveReviewed;
  if (!Number.isInteger(window) || window < 1) throw new RangeError('review window must be positive');
  const cases = new Map<
    string,
    { caseId: string; reviewedAt: string; verdict: LadderVerdict; highSeverity: boolean }
  >();
  for (const d of decisions) {
    if (
      d.action !== o.action ||
      (o.segment === null ? d.segment === null : d.segment !== o.segment) ||
      d.verdict === 'unreviewed'
    )
      continue;
    const previous = cases.get(d.caseId);
    cases.set(d.caseId, {
      caseId: d.caseId,
      reviewedAt: previous && previous.reviewedAt > d.reviewedAt! ? previous.reviewedAt : d.reviewedAt!,
      verdict:
        d.verdict === 'approved' && (!previous || previous.verdict === 'approved') ? 'approved' : 'rejected',
      highSeverity: d.highSeverity || (previous?.highSeverity ?? false),
    });
  }
  const reviewed = [...cases.values()]
    .sort((a, b) => a.reviewedAt.localeCompare(b.reviewedAt) || a.caseId.localeCompare(b.caseId))
    .slice(-window);
  const progress = { reviewedCases: reviewed.length, window };
  if (reviewed.length < window)
    return {
      holds: false,
      reason: `${reviewed.length} of ${window} consecutive reviewed cases`,
      ...progress,
    };
  const severe = reviewed.filter((d) => d.highSeverity).length;
  if (severe) return { holds: false, reason: `${severe} high-severity failures in the window`, ...progress };
  const unedited = reviewed.filter((d) => d.verdict === 'approved').length / reviewed.length;
  return unedited >= PROMOTION.uneditedRate
    ? {
        holds: true,
        reason: `unedited ${Math.round(unedited * 100)}% over the last ${reviewed.length} reviewed cases`,
        ...progress,
      }
    : {
        holds: false,
        reason: `unedited ${Math.round(unedited * 100)}%, under ${PROMOTION.uneditedRate * 100}%`,
        ...progress,
      };
}

/** A verdict that is a regression: demotion is automatic on one (EVALS.md section 5). */
export const isRegression = (d: Pick<LadderDecision, 'verdict' | 'highSeverity'>): boolean =>
  d.verdict === 'rejected' || d.highSeverity;

/** Demotion is automatic on a regression: a rejected or high-severity decision after promotion. */
export function demotionDue(
  decisions: readonly LadderDecision[],
  o: { action: string; segment?: string | null; since: Date },
): boolean {
  return decisions.some(
    (d) =>
      d.action === o.action &&
      (o.segment === undefined || d.segment === o.segment) &&
      d.reviewedAt !== null &&
      Date.parse(d.reviewedAt) >= o.since.getTime() &&
      isRegression(d),
  );
}
