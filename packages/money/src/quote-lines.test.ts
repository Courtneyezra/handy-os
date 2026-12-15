/**
 * A moved-over line is judged for the Construction Industry Scheme as the old app charged it, however
 * the re-file files it now (the move-over changes no pound, so it must change no withholding).
 */
import { describe, expect, it } from 'vitest';
import { jobWithinCis } from './cis';
import { pricedLinesOfQuote } from './quote-lines';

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
    expect(jobWithinCis(pricedLinesOfQuote([{ ...plumbing, flags: ['imported'] }]))).toBe(true);
  });

  it('prices the same pence either way', () => {
    const sum = (lines: ReturnType<typeof pricedLinesOfQuote>) =>
      lines.reduce((total, line) => total + line.grossPence, 0);
    expect(sum(pricedLinesOfQuote([{ ...plumbing, flags: ['imported'] }]))).toBe(
      sum(pricedLinesOfQuote([plumbing])),
    );
  });
});
