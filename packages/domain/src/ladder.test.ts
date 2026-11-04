import { expect, it } from 'vitest';
import { promotionHolds, type LadderDecision } from './ladder';

const decision = (i: number): LadderDecision => ({
  caseId: `case-${i}`,
  action: 'send',
  segment: 'tap',
  verdict: 'approved',
  decidedAt: new Date(i * 60000).toISOString(),
  reviewedAt: new Date(i * 60000 + 1000).toISOString(),
  highSeverity: false,
});
const check = (rows: LadderDecision[]) => promotionHolds(rows, { action: 'send', segment: 'tap' });
it('counts cases once, requiring every reviewed decision to agree', () => {
  const rows = Array.from({ length: 100 }, (_, i) => decision(i));
  expect(check(rows.map((d) => ({ ...d, caseId: 'one' }))).holds).toBe(false);
  expect(check(rows.map((d, i) => ({ ...d, verdict: i < 10 ? 'edited' : 'approved' })))).toMatchObject({
    holds: true,
  });
  expect(check(rows.map((d, i) => ({ ...d, verdict: i < 11 ? 'edited' : 'approved' })))).toMatchObject({
    holds: false,
  });
  expect(check([...rows, { ...decision(101), caseId: 'case-0', verdict: 'rejected' }]).reason).toContain(
    '99%',
  );
  expect(check([...rows, { ...decision(101), caseId: 'case-0', highSeverity: true }]).holds).toBe(false);
});
it('orders the case window by its latest review, retaining earlier failures within that case', () => {
  const rows = Array.from({ length: 101 }, (_, i) => decision(i));
  rows[0] = { ...rows[0]!, highSeverity: true };
  expect(check(rows).holds).toBe(true);
  expect(check([...rows, { ...decision(200), caseId: 'case-0' }]).holds).toBe(false);
  expect(check([...rows, { ...decision(201), segment: 'other', highSeverity: true }]).holds).toBe(true);
});

it('keeps older failing segment cases separate from newer passing cases', () => {
  const fencing = Array.from({ length: 100 }, (_, i) => ({
    ...decision(i),
    segment: 'fencing',
    verdict: i < 11 ? ('edited' as const) : ('approved' as const),
  }));
  const plumbing = Array.from({ length: 100 }, (_, i) => ({ ...decision(i + 100), segment: 'plumbing' }));
  const rows = [...fencing, ...plumbing];
  expect(promotionHolds(rows, { action: 'send', segment: 'fencing' }).holds).toBe(false);
  expect(promotionHolds(rows, { action: 'send', segment: 'plumbing' }).holds).toBe(true);
});

it('allows a separate action window without changing the default 100-case policy', () => {
  const rows = Array.from({ length: 50 }, (_, i) => decision(i));
  expect(promotionHolds(rows, { action: 'send', segment: 'tap', consecutiveReviewed: 50 }).holds).toBe(true);
  expect(check(rows).holds).toBe(false);
  expect(() => promotionHolds(rows, { action: 'send', segment: 'tap', consecutiveReviewed: 0 })).toThrow(
    RangeError,
  );
});
