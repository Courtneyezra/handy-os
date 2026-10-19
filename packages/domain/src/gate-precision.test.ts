import { describe, expect, it } from 'vitest';
import { gatePrecision, quoteEditSeverity } from './gate-precision';

describe('quote edit severity', () => {
  const draft = { totalPence: 10_000, lineKeys: ['plumbing_minor', 'general_fixing'] };

  it('is none when the sent quote is the draft', () => {
    expect(quoteEditSeverity(draft, { ...draft, lineKeys: ['general_fixing', 'plumbing_minor'] }, 0.1)).toBe(
      'none',
    );
  });

  it('is minor when only the total moved, within the allowance', () => {
    expect(quoteEditSeverity(draft, { ...draft, totalPence: 11_000 }, 0.1)).toBe('minor');
    expect(quoteEditSeverity(draft, { ...draft, totalPence: 9_000 }, 0.1)).toBe('minor');
    expect(quoteEditSeverity(draft, { ...draft, totalPence: 11_001 }, 0.1)).toBe('major');
  });

  it('is major when a line was added or removed', () => {
    expect(quoteEditSeverity(draft, { ...draft, lineKeys: ['plumbing_minor'] }, 0.1)).toBe('major');
    expect(quoteEditSeverity(draft, { ...draft, lineKeys: [...draft.lineKeys, 'general_fixing'] }, 0.1)).toBe(
      'major',
    );
  });
});

describe('gate precision', () => {
  it('is the share of sent quotes with at most minor edits, per category; pending and reopened passes apart', () => {
    const result = gatePrecision([
      { category: 'tap_replacement', outcome: { kind: 'sent', severity: 'none' } },
      { category: 'tap_replacement', outcome: { kind: 'sent', severity: 'minor' } },
      { category: 'tap_replacement', outcome: { kind: 'sent', severity: 'major' } },
      { category: 'tap_replacement', outcome: { kind: 'reopened' } },
      { category: 'shelving', outcome: { kind: 'pending' } },
    ]);
    expect(result.perCategory.tap_replacement).toEqual({
      passes: 4,
      pending: 0,
      reopened: 1,
      sent: 3,
      precise: 2,
      precision: 2 / 3,
    });
    expect(result.perCategory.shelving).toMatchObject({ passes: 1, pending: 1, precision: null });
    expect(result.overall).toMatchObject({ passes: 5, sent: 3, precise: 2, precision: 2 / 3 });
    expect(gatePrecision([]).overall.precision).toBeNull();
  });
});
