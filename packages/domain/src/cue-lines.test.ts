import { describe, expect, it } from 'vitest';
import { CUE_KEYS, CUE_LINES, cuesOf, type CueFacts } from './cue-lines';

const all: CueFacts = {
  vetting: true,
  invoiceRecords: true,
  proofOfWork: true,
  oneVisit: true,
  materialsListed: true,
  lowerPrice: true,
};
const none: CueFacts = {
  vetting: false,
  invoiceRecords: false,
  proofOfWork: false,
  oneVisit: false,
  materialsListed: false,
  lowerPrice: false,
};
// The directives of a customer in the standard version, which carry no cue (HAO-1102).
const standard = { leadWith: 'standard', concernAnswers: [], showProof: [] };

describe('cue lines (the plan of card-e63af4b7-cue-plan, part 3)', () => {
  it('gives the standard version no cue, whatever the page shows', () => {
    expect(cuesOf(standard, all)).toEqual([]);
  });

  it('leads with what the page leads with, then the worries it answers', () => {
    expect(
      cuesOf(
        { leadWith: 'scope_certainty', concernAnswers: ['reliability'], showProof: ['proof_of_work'] },
        all,
      ),
    ).toEqual(['scope', 'refund', 'proof']);
  });

  it('reads a price focus as Let us pick, only where the page offers it cheaper', () => {
    const price = { leadWith: 'inclusions', concernAnswers: [], showProof: [] };
    expect(cuesOf(price, all)).toEqual(['lower_price']);
    expect(cuesOf(price, { ...all, lowerPrice: false })).toEqual([]);
  });

  it('says nothing the page does not show: unset proof, one visit and listed materials', () => {
    const asked = {
      leadWith: 'standard',
      concernAnswers: ['disruption', 'materials'],
      showProof: ['invoice_records', 'vetting'],
    };
    expect(cuesOf(asked, none)).toEqual([]);
    expect(cuesOf(asked, all)).toEqual(['disruption', 'materials', 'invoice', 'who_comes']);
  });

  it('has no line for urgency, whose earliest start already comes first', () => {
    expect(cuesOf({ leadWith: 'timing', concernAnswers: ['timing'], showProof: [] }, all)).toEqual([]);
  });

  it('keeps every line free of figures, guarantees and anything free', () => {
    for (const key of CUE_KEYS)
      for (const words of Object.values(CUE_LINES[key])) {
        expect(words).not.toMatch(/\d|£|free|guarantee|\bpromise[sd]?\b.*\b(?:days|months)\b/i);
      }
  });
});
