/**
 * The quote-readiness decision (HAO-1988 part quote-readiness): a case enters quoting on a pass
 * bound to its scope revision, or is refused with the one gap to close; the pass is spent when the
 * scope, the rules or the case's quote moves; the quoter returns one named gap.
 */
import { describe, expect, it } from 'vitest';
import type { ScopingAssessment } from '@handy-os/contracts';
import { open, recordFact, type CaseFile } from './case-file';
import {
  passStillHolds,
  pendingDraftInvalidated,
  quoteReadiness,
  quoterGap,
  quoterGapHasFreshEvidence,
  scopeRevision,
} from './quote-readiness';
import { SCOPING_ASSESSMENT_KEY, scopeFactIds, scopedReady } from './scoping';

const tap: ScopingAssessment = {
  decision: 'ready_to_draft',
  reasons: ['The customer named one tap and said it drips'],
  lines: [
    {
      task: 'Replace one kitchen mixer tap',
      category: 'plumbing_minor',
      minutesLow: 45,
      minutesHigh: 80,
      confidence: 'medium',
      basis: 'One mixer tap, replacement supplied, isolation valve works',
      assumptions: [],
    },
  ],
  unknowns: [],
};

function fixture(): CaseFile {
  const opened = open({
    identity: {
      ok: true,
      personId: 'p1',
      customerId: null,
      role: 'new_person',
      isNew: true,
      canonical: 'phone:+447700900942',
      propertyId: null,
      landlordId: null,
      name: 'Sam',
    },
    channel: 'whatsapp',
    address: '+447700900942',
    firstTurn: {
      at: '2026-10-09T10:00:00.000Z',
      channel: 'whatsapp',
      kind: 'text',
      body: 'Replace one kitchen mixer tap, NG9 2AB',
      media: [],
    },
  });
  if (!opened.ok) throw new Error(opened.reason);
  const file = opened.value;
  const source = { kind: 'thread' as const, turnId: file.turns[0]!.id };
  for (const [key, value] of [
    ['job_type', 'Replace one kitchen mixer tap'],
    ['location', 'NG9 2AB'],
  ] as const)
    recordFact(file, { key, value, source, by: 'scoping' });
  return file;
}

function assess(file: CaseFile, assessment: ScopingAssessment): void {
  recordFact(file, {
    key: SCOPING_ASSESSMENT_KEY,
    value: JSON.stringify({
      assessment,
      scopeFactIds: scopeFactIds(file),
      evaluatedTurnId: file.turns.at(-1)!.id,
    }),
    source: { kind: 'thread', turnId: file.turns.at(-1)!.id },
    by: 'scoping',
  });
}

function withLine(change: Partial<ScopingAssessment['lines'][number]>): ScopingAssessment {
  return { ...tap, lines: [{ ...tap.lines[0]!, ...change }] };
}

describe('quote readiness', () => {
  it('passes a complete case and binds the pass to its scope revision', () => {
    const file = fixture();
    assess(file, tap);
    const decision = quoteReadiness(file);
    expect(decision.verdict).toBe('pass');
    expect(scopedReady(file)).toBe(true);
    if (decision.verdict === 'pass')
      expect(decision.binding).toEqual({
        rulesVersion: 1,
        scopeRevision: scopeRevision(file),
        quoteRef: null,
      });
  });

  it.each([
    ['a tap that leaks somewhere unknown', withLine({ confidence: 'low' }), 'line:1:confidence', 1],
    ['a plumbing range wider than 3 times', withLine({ minutesLow: 20, minutesHigh: 90 }), 'line:1:range', 1],
    ['a line with no bounded time', withLine({ minutesLow: null, minutesHigh: null }), 'line:1:time', 1],
    [
      'an open unknown',
      {
        ...tap,
        unknowns: [
          { key: 'valve', detail: 'whether the isolation valve works', affects: ['price' as const] },
        ],
      },
      'unknown:valve',
      0,
    ],
  ])('refuses %s with the one gap to close', (_name, assessment, key) => {
    const file = fixture();
    assess(file, assessment);
    const decision = quoteReadiness(file);
    expect(decision).toMatchObject({ verdict: 'refuse', gap: { key } });
  });

  it('allows the same spread on plain general fixing that plumbing refuses', () => {
    const file = fixture();
    assess(file, withLine({ category: 'general_fixing', minutesLow: 20, minutesHigh: 75 }));
    expect(quoteReadiness(file).verdict).toBe('pass');
  });

  it('refuses a missing postcode as the postcode gap, and a missing assessment as the assessment gap', () => {
    const noAssessment = fixture();
    expect(quoteReadiness(noAssessment)).toMatchObject({ verdict: 'refuse', gap: { key: 'assessment' } });
    const noPostcode = fixture();
    noPostcode.job.location = 'NG9';
    expect(quoteReadiness(noPostcode)).toMatchObject({
      verdict: 'refuse',
      gap: { key: 'postcode', evidence: 'answer' },
    });
  });

  it('spends the pass when a material correction arrives, and leaves a courtesy or date preference alone', () => {
    const file = fixture();
    assess(file, tap);
    const passed = quoteReadiness(file);
    if (passed.verdict !== 'pass') throw new Error('expected a pass');
    const before = scopeRevision(file);

    recordFact(file, {
      key: 'customer_timeframe',
      value: 'any day next week',
      source: { kind: 'thread', turnId: file.turns[0]!.id },
      by: 'scoping',
    });
    expect(scopeRevision(file)).toBe(before);
    expect(pendingDraftInvalidated(file, passed.binding)).toBe(false);
    expect(passStillHolds(file, passed.binding).verdict).toBe('pass');

    recordFact(file, {
      key: 'job_detail',
      value: 'It is a wall-mounted tap, not a deck mixer',
      source: { kind: 'thread', turnId: file.turns[0]!.id },
      by: 'scoping',
    });
    expect(scopeRevision(file)).not.toBe(before);
    expect(pendingDraftInvalidated(file, passed.binding)).toBe(true);
    expect(passStillHolds(file, passed.binding)).toMatchObject({
      verdict: 'refuse',
      gap: { key: 'assessment', evidence: 'assessment' },
    });
  });

  it('does not let a pass cover a second draft on the same case', () => {
    const file = fixture();
    assess(file, tap);
    const passed = quoteReadiness(file);
    if (passed.verdict !== 'pass') throw new Error('expected a pass');
    file.job.quoteRef = 'quote-1';
    expect(passStillHolds(file, passed.binding).verdict).toBe('refuse');
  });

  it('refuses a pass given under older rules', () => {
    const file = fixture();
    assess(file, tap);
    const passed = quoteReadiness(file);
    if (passed.verdict !== 'pass') throw new Error('expected a pass');
    expect(passStillHolds(file, { ...passed.binding, rulesVersion: 0 }).verdict).toBe('refuse');
  });
});

describe('the quoter returning a gap', () => {
  it('accepts exactly one named gap and refuses generic or several', () => {
    const file = fixture();
    assess(file, tap);
    expect(quoterGap(file, [{ key: 'unknown', detail: 'need more info' }])).toMatchObject({
      verdict: 'refused',
    });
    expect(
      quoterGap(file, [
        { key: 'valve', detail: 'isolation valve' },
        { key: 'parts', detail: 'who supplies the tap' },
      ]),
    ).toMatchObject({ verdict: 'refused' });
    expect(quoterGap(file, [{ key: 'valve', detail: 'whether the isolation valve works' }])).toMatchObject({
      verdict: 'return_to_scoping',
      gap: { key: 'valve' },
    });
  });

  it('counts only a moved scope as fresh evidence', () => {
    const file = fixture();
    assess(file, tap);
    const returned = quoterGap(file, [{ key: 'valve', detail: 'whether the isolation valve works' }]);
    if (returned.verdict !== 'return_to_scoping') throw new Error('expected a return');
    expect(quoterGapHasFreshEvidence(file, returned)).toBe(false);
    recordFact(file, {
      key: 'job_detail',
      value: 'The isolation valve works',
      source: { kind: 'thread', turnId: file.turns[0]!.id },
      by: 'scoping',
    });
    expect(quoterGapHasFreshEvidence(file, returned)).toBe(true);
  });
});
