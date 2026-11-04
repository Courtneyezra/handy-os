import { promotionHolds, type LadderDecision } from './ladder';

export const SKU_AUTO_SEND_REVIEWED_CASES = 50;
export const SKU_AUTO_SEND_ACTION = 'quote.auto_send';
export const skuSegment = (skuId: string): string => `sku_${skuId.replaceAll('-', '')}`;

export interface SkuAutoSendDraft {
  lines: readonly {
    skuId: string | null;
    confidence: 'high' | 'medium' | 'low' | null;
    mediaSupportsScope: boolean;
    needsReview: boolean;
  }[];
  openQuestions: number;
  totalPence: number;
  profitFloorPasses: boolean;
  pricingLimitsPass: boolean;
  flagged: boolean;
}

export type SkuAutoSendReason =
  | 'disabled'
  | 'no_lines'
  | 'not_catalogue'
  | 'low_confidence'
  | 'open_questions'
  | 'unsupported_scope'
  | 'needs_review'
  | 'ladder_not_auto'
  | 'ladder_evidence'
  | 'over_cap'
  | 'profit_floor'
  | 'pricing_limits'
  | 'flagged';

/** No IO: every line must qualify independently, including its own SKU's reviewed evidence. */
export function skuAutoSendEligibility(
  draft: SkuAutoSendDraft,
  policy: { enabled: boolean; maxValuePence: number },
  ladder: { levels: Readonly<Record<string, string>>; decisions: readonly LadderDecision[] },
): { eligible: boolean; reasons: SkuAutoSendReason[] } {
  const reasons = new Set<SkuAutoSendReason>();
  if (!policy.enabled) reasons.add('disabled');
  if (!draft.lines.length) reasons.add('no_lines');
  if (draft.openQuestions !== 0) reasons.add('open_questions');
  if (
    !Number.isSafeInteger(draft.totalPence) ||
    draft.totalPence <= 0 ||
    draft.totalPence > policy.maxValuePence
  )
    reasons.add('over_cap');
  if (!draft.profitFloorPasses) reasons.add('profit_floor');
  if (!draft.pricingLimitsPass) reasons.add('pricing_limits');
  if (draft.flagged) reasons.add('flagged');
  for (const line of draft.lines) {
    if (!line.skuId) reasons.add('not_catalogue');
    if (line.confidence !== 'high') reasons.add('low_confidence');
    if (!line.mediaSupportsScope) reasons.add('unsupported_scope');
    if (line.needsReview) reasons.add('needs_review');
    if (!line.skuId) continue;
    const segment = skuSegment(line.skuId);
    if (ladder.levels[segment] !== 'auto') reasons.add('ladder_not_auto');
    if (
      !promotionHolds(ladder.decisions, {
        action: SKU_AUTO_SEND_ACTION,
        segment,
        consecutiveReviewed: SKU_AUTO_SEND_REVIEWED_CASES,
      }).holds
    )
      reasons.add('ladder_evidence');
  }
  return { eligible: reasons.size === 0, reasons: [...reasons] };
}
