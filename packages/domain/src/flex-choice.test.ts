/**
 * The customer's choice of day against its date tier: Pick a Day takes one offered day, Flex up to
 * its number, Relax none.
 */
import { describe, expect, it } from 'vitest';
import { checkFlexChoice, type FlexChoiceRule } from './flex-choice';

const PICK: FlexChoiceRule = {
  tier: 'pick_a_day',
  label: 'Pick a Day',
  chooser: 'exact_date',
  maxDates: 1,
  horizonDays: 14,
};
const FLEX: FlexChoiceRule = {
  tier: 'flex',
  label: 'Flex',
  chooser: 'up_to_dates',
  maxDates: 3,
  horizonDays: 7,
};
const RELAX: FlexChoiceRule = {
  tier: 'relax',
  label: 'Relax',
  chooser: 'business_picks',
  maxDates: 0,
  horizonDays: 14,
};
const OFFERED = ['2026-11-09', '2026-11-10', '2026-11-12', '2026-11-13'];
const FIRST = '2026-11-09';

describe('a customer’s choice of day', () => {
  it('takes one offered day for Pick a Day', () => {
    expect(checkFlexChoice(PICK, { tier: 'pick_a_day', dates: ['2026-11-10'] }, OFFERED, FIRST)).toEqual({
      ok: true,
    });
    expect(
      checkFlexChoice(PICK, { tier: 'pick_a_day', dates: ['2026-11-09', '2026-11-10'] }, OFFERED, FIRST),
    ).toEqual({ ok: false, reasons: ['Pick a Day takes one day'] });
    expect(checkFlexChoice(PICK, { tier: 'pick_a_day', dates: [] }, OFFERED, FIRST)).toEqual({
      ok: false,
      reasons: ['no day was chosen'],
    });
  });

  it('takes one to three offered days within seven for Flex, a repeat counted once', () => {
    expect(
      checkFlexChoice(
        FLEX,
        { tier: 'flex', dates: ['2026-11-09', '2026-11-12', '2026-11-12', '2026-11-13'] },
        OFFERED,
        FIRST,
      ),
    ).toEqual({ ok: true });
    expect(checkFlexChoice(FLEX, { tier: 'flex', dates: OFFERED }, OFFERED, FIRST)).toEqual({
      ok: false,
      reasons: ['Flex takes at most 3 days'],
    });
    expect(checkFlexChoice(FLEX, { tier: 'flex', dates: ['2026-11-11'] }, OFFERED, FIRST)).toEqual({
      ok: false,
      reasons: ['2026-11-11 is not offered'],
    });
    expect(
      checkFlexChoice(FLEX, { tier: 'flex', dates: ['2026-11-16'] }, [...OFFERED, '2026-11-16'], FIRST),
    ).toEqual({ ok: false, reasons: ['2026-11-16 is outside the 7-day window'] });
    expect(checkFlexChoice(FLEX, { tier: 'flex', dates: ['2026-11-08'] }, OFFERED, FIRST)).toEqual({
      ok: false,
      reasons: ['2026-11-08 is outside the 7-day window'],
    });
    expect(checkFlexChoice(FLEX, { tier: 'flex', dates: ['soon'] }, OFFERED, FIRST)).toEqual({
      ok: false,
      reasons: ['soon is not a date'],
    });
  });

  it('takes no day for Relax: the business picks', () => {
    expect(checkFlexChoice(RELAX, { tier: 'relax', dates: [] }, [], FIRST)).toEqual({ ok: true });
    expect(checkFlexChoice(RELAX, { tier: 'relax', dates: ['2026-11-09'] }, OFFERED, FIRST)).toEqual({
      ok: false,
      reasons: ['Relax takes no day: the business picks one'],
    });
  });

  it('refuses a choice made for another tier', () => {
    expect(checkFlexChoice(FLEX, { tier: 'relax', dates: ['2026-11-09'] }, OFFERED, FIRST)).toEqual({
      ok: false,
      reasons: ['the choice is for relax, not flex'],
    });
  });
});
