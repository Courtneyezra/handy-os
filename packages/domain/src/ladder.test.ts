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

it('pools every category when no segment is named, counting the last 100 cases of the action', () => {
  // Hand-worked: 60 plumbing then 40 fencing cases, 10 edited among them: 90 of 100 unedited.
  const rows = Array.from({ length: 100 }, (_, i) => ({
    ...decision(i),
    segment: i < 60 ? 'plumbing' : 'fencing',
    verdict: i % 10 === 0 ? ('edited' as const) : ('approved' as const),
  }));
  const pooled = (xs: LadderDecision[]) => promotionHolds(xs, { action: 'send', segment: null });
  expect(promotionHolds(rows, { action: 'send', segment: 'fencing' })).toMatchObject({
    holds: false,
    reviewedCases: 40,
  });
  expect(pooled(rows)).toEqual({
    holds: true,
    reason: 'unedited 90% over the last 100 reviewed cases',
    reviewedCases: 100,
    window: 100,
  });
  expect(pooled(rows.slice(1))).toMatchObject({ holds: false, reviewedCases: 99 });
  // Cases with no category are no job category: they neither fill the pool nor block it.
  const uncategorised = Array.from({ length: 5 }, (_, i) => ({
    ...decision(i + 300),
    segment: null,
    highSeverity: true,
  }));
  expect(pooled([...rows, ...uncategorised])).toMatchObject({ holds: true, reviewedCases: 100 });
  expect(pooled([...rows.slice(5), ...uncategorised]).reviewedCases).toBe(95);
  // An 11th edit pushes it to 89%; another action's cases are not counted.
  expect(pooled(rows.map((d, i) => (i === 1 ? { ...d, verdict: 'edited' as const } : d))).holds).toBe(false);
  expect(pooled(rows.map((d) => ({ ...d, action: 'other' }))).reviewedCases).toBe(0);
  // One high-severity mark in any category blocks it; once 100 newer cases push it out, it holds.
  const severe = rows.map((d, i) => (i === 5 ? { ...d, highSeverity: true } : d));
  expect(pooled(severe)).toMatchObject({ holds: false, reason: '1 high-severity failures in the window' });
  const newer = Array.from({ length: 100 }, (_, i) => ({ ...decision(i + 500), segment: 'tiling' }));
  expect(pooled([...severe, ...newer]).holds).toBe(true);
});
