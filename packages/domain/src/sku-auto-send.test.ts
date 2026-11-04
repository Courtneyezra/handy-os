import { describe, expect, it } from 'vitest';
import {
  skuAutoSendEligibility,
  skuSegment,
  SKU_AUTO_SEND_ACTION,
  type SkuAutoSendDraft,
} from './sku-auto-send';
import type { LadderDecision } from './ladder';

const sku = '11111111-1111-4111-8111-111111111111';
const segment = skuSegment(sku);
const policy = { enabled: true, maxValuePence: 30_000 };
const draft: SkuAutoSendDraft = {
  lines: [{ skuId: sku, confidence: 'high', mediaSupportsScope: true, needsReview: false }],
  openQuestions: 0,
  totalPence: 30_000,
  profitFloorPasses: true,
  pricingLimitsPass: true,
  flagged: false,
};
const cases = (n: number): LadderDecision[] =>
  Array.from({ length: n }, (_, i) => ({
    caseId: `case-${i}`,
    action: SKU_AUTO_SEND_ACTION,
    segment,
    decidedAt: new Date(i * 1000).toISOString(),
    reviewedAt: new Date(i * 1000 + 500).toISOString(),
    verdict: i >= 45 ? 'edited' : 'approved',
    highSeverity: false,
  }));
const check = (d = draft, decisions = cases(50), levels = { [segment]: 'auto' }, p = policy) =>
  skuAutoSendEligibility(d, p, { levels, decisions });

describe('SKU auto-send eligibility', () => {
  it('admits exactly £300 at exactly 90% of 50 distinct reviewed cases', () => {
    expect(check()).toEqual({ eligible: true, reasons: [] });
    expect(check({ ...draft, totalPence: 30_001 }).reasons).toContain('over_cap');
    expect(check(draft, cases(49)).reasons).toContain('ladder_evidence');
    expect(check(draft, cases(50), { [segment]: 'approve' }).reasons).toContain('ladder_not_auto');
  });
  it('uses the last reviewed cases, not unreviewed sends or repeated decisions on one case', () => {
    const evidence = cases(50);
    expect(
      check(draft, [
        ...evidence,
        { ...evidence[49]!, caseId: 'new', verdict: 'edited', reviewedAt: new Date(100_000).toISOString() },
      ]).eligible,
    ).toBe(false);
    expect(
      check(draft, [
        ...evidence,
        ...cases(100).map((d) => ({ ...d, verdict: 'unreviewed' as const, reviewedAt: null })),
      ]).eligible,
    ).toBe(true);
    expect(
      check(
        draft,
        Array.from({ length: 50 }, () => evidence[49]!),
      ).eligible,
    ).toBe(false);
    expect(
      check(
        draft,
        evidence.map((d, i) => ({ ...d, highSeverity: i === 49 })),
      ).eligible,
    ).toBe(false);
  });
  it('ignores older approvals outside the last 50 reviewed cases', () => {
    const evidence = cases(60).map((d, i) => ({
      ...d,
      verdict: i >= 54 ? ('edited' as const) : ('approved' as const),
    }));
    expect(check(draft, evidence).reasons).toContain('ladder_evidence');
  });
  it.each([
    [{ ...draft, openQuestions: 1 }, 'open_questions'],
    [{ ...draft, flagged: true }, 'flagged'],
    [{ ...draft, profitFloorPasses: false }, 'profit_floor'],
    [{ ...draft, pricingLimitsPass: false }, 'pricing_limits'],
    [{ ...draft, lines: [] }, 'no_lines'],
    [{ ...draft, totalPence: NaN }, 'over_cap'],
  ] as const)('fails closed for a draft restriction', (d, reason) => {
    expect(check(d).reasons).toContain(reason);
  });
  it.each([
    [{ skuId: null }, 'not_catalogue'],
    [{ confidence: 'medium' }, 'low_confidence'],
    [{ mediaSupportsScope: false }, 'unsupported_scope'],
    [{ needsReview: true }, 'needs_review'],
    [{ skuId: 'unproven-sku' }, 'ladder_not_auto'],
  ] as const)('requires every line to pass', (change, reason) => {
    expect(check({ ...draft, lines: [...draft.lines, { ...draft.lines[0]!, ...change }] }).reasons).toContain(
      reason,
    );
  });
  it('honours the kill switch', () => {
    expect(check(draft, cases(50), { [segment]: 'auto' }, { ...policy, enabled: false }).reasons).toContain(
      'disabled',
    );
  });
});
