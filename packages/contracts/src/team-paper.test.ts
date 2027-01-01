/**
 * Intent: HAO-1122's follow-up (HAO-2039), the rule for a paper a handyman sends back: code, not the
 * photo model, decides whether a reading becomes his insured-until day or goes on to Ben's Gas Safe
 * check. The worker's tests play the refusals through the real path; this file owns the edges of the
 * rule: whose name counts, the furthest day taken, and what a Gas Safe side needs. Every day is typed.
 */
import { describe, expect, it } from 'vitest';
import { judgeReturnedPaper, paperIsHis, type PaperReading } from './team-paper';

const TODAY = '2027-03-01';
const asked = {
  askedFor: ['insurance', 'gas_safe'] as const,
  insuredUntil: '2027-03-21',
  name: 'Test Handyman',
};
const insurance = (over: Partial<PaperReading>): PaperReading => ({
  paper: 'insurance',
  holder: 'Test Handyman',
  endsOn: '2028-03-20',
  side: null,
  licence: null,
  ...over,
});

describe('paperIsHis', () => {
  it('takes his surname in an initial or a trading name, with accents and apostrophes dropped', () => {
    expect(paperIsHis('T. HANDYMAN', 'Test Handyman')).toBe(true);
    expect(paperIsHis('Handyman Property Repairs Ltd', 'Test Handyman')).toBe(true);
    expect(paperIsHis('Sean OBrien-Smith', "Seán O'Brien")).toBe(true);
    expect(paperIsHis('Zoë Brontë', 'Zoe Bronte')).toBe(true);
  });

  it('refuses a name without his surname, a surname inside a longer word, and an empty name', () => {
    expect(paperIsHis('Jones Roofing Ltd', 'Test Handyman')).toBe(false);
    expect(paperIsHis('Handymania Ltd', 'Test Handyman')).toBe(false);
    expect(paperIsHis('Test Handyman', '')).toBe(false);
  });
});

describe('judgeReturnedPaper for insurance', () => {
  it('takes a day 550 days off and refuses one 551 days off as a misread year', () => {
    expect(judgeReturnedPaper(insurance({ endsOn: '2028-09-01' }), 'high', asked, TODAY)).toEqual({
      take: 'insurance',
      endsOn: '2028-09-01',
    });
    expect(judgeReturnedPaper(insurance({ endsOn: '2028-09-02' }), 'high', asked, TODAY)).toEqual({
      refuse: 'too_far',
    });
  });

  it('refuses a day already past even when none is on file, and takes one later with none on file', () => {
    const none = { ...asked, insuredUntil: null };
    expect(judgeReturnedPaper(insurance({ endsOn: '2027-02-28' }), 'high', none, TODAY)).toEqual({
      refuse: 'not_later',
    });
    expect(judgeReturnedPaper(insurance({ endsOn: '2027-03-22' }), 'medium', none, TODAY)).toEqual({
      take: 'insurance',
      endsOn: '2027-03-22',
    });
  });

  it('refuses a paper the ask did not name, and a reading missing the name or the day', () => {
    const gasOnly = { ...asked, askedFor: ['gas_safe'] as const };
    expect(judgeReturnedPaper(insurance({}), 'high', gasOnly, TODAY)).toEqual({ refuse: 'not_asked' });
    expect(judgeReturnedPaper(insurance({ holder: null }), 'high', asked, TODAY)).toEqual({
      refuse: 'unreadable',
    });
    expect(judgeReturnedPaper(insurance({ endsOn: null }), 'high', asked, TODAY)).toEqual({
      refuse: 'unreadable',
    });
    expect(judgeReturnedPaper(null, null, asked, TODAY)).toEqual({ refuse: 'unreadable' });
  });
});

describe('judgeReturnedPaper for a Gas Safe card', () => {
  const card = (over: Partial<PaperReading>): PaperReading => ({
    paper: 'gas_safe',
    holder: 'Test Handyman',
    endsOn: null,
    side: 'front',
    licence: '7654321',
    ...over,
  });

  it('passes a front on with its licence number, and a back with nothing read off it', () => {
    expect(judgeReturnedPaper(card({}), 'high', asked, TODAY)).toEqual({
      take: 'gas_safe',
      side: 'front',
      licence: '7654321',
    });
    expect(
      judgeReturnedPaper(card({ side: 'back', holder: null, licence: null }), 'high', asked, TODAY),
    ).toEqual({
      take: 'gas_safe',
      side: 'back',
    });
  });

  it('refuses a front with no licence number or in another name, and a card of no side', () => {
    expect(judgeReturnedPaper(card({ licence: null }), 'high', asked, TODAY)).toEqual({
      refuse: 'unreadable',
    });
    expect(judgeReturnedPaper(card({ holder: 'A Jones' }), 'high', asked, TODAY)).toEqual({
      refuse: 'not_his',
    });
    expect(judgeReturnedPaper(card({ side: null }), 'high', asked, TODAY)).toEqual({ refuse: 'unreadable' });
  });
});
