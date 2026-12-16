/**
 * A moved-over line is judged for the Construction Industry Scheme as the old app charged it, however
 * the re-file files it now (the move-over changes no pound, so it must change no withholding).
 */
import { describe, expect, it } from 'vitest';
import { jobWithinCis } from './cis';
import { IMPORTED_FLAG, pricedLinesOfQuote } from './quote-lines';

const plumbing = {
  category: 'plumbing_minor' as const,
  labourPence: 9000,
  materialsPence: 0,
  adjustmentPence: 0,
  vatRateBps: 0,
};

describe('a moved-over line after the re-file', () => {
  it('stays within the scheme where plumbing alone would be outside it', () => {
    expect(jobWithinCis(pricedLinesOfQuote([plumbing]))).toBe(false);
    expect(jobWithinCis(pricedLinesOfQuote([{ ...plumbing, flags: [IMPORTED_FLAG] }]))).toBe(true);
  });

  it('prices the same 9,000p either way', () => {
    const sum = (lines: ReturnType<typeof pricedLinesOfQuote>) =>
      lines.reduce((total, line) => total + line.grossPence, 0);
    expect(sum(pricedLinesOfQuote([{ ...plumbing, flags: [IMPORTED_FLAG] }]))).toBe(9000);
    expect(sum(pricedLinesOfQuote([plumbing]))).toBe(9000);
  });
});
