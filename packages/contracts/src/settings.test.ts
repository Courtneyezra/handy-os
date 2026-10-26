/** The service area and cancellation terms in the words customers are told. */
import { describe, expect, it } from 'vitest';
import {
  areaWords,
  CancellationPolicy,
  cancellationWords,
  DEFAULT_CANCELLATION_POLICY,
  DEFAULT_HOUSE_RULES,
  houseRulesFrom,
  houseRulesWords,
  outOfAreaWords,
  ServiceAreaDistricts,
} from './settings';

describe('the service area in words', () => {
  it('names each postcode area once, Nottingham first, with its runs of districts', () => {
    expect(areaWords(['NG1', 'NG2', 'NG3', 'NG7', 'NG9', 'NG10', 'DE7', 'DE72'])).toBe(
      'Nottingham postcodes NG1 to NG3, NG7, NG9 and NG10, and Derby postcodes DE7 and DE72',
    );
    expect(areaWords(['NG5'])).toBe('Nottingham postcodes NG5');
    expect(areaWords(['S1', 'NG1'])).toBe('Nottingham postcodes NG1, and S postcodes S1');
  });

  it('holds a list to real districts, each once', () => {
    expect(ServiceAreaDistricts.safeParse(['NG1', 'DE72']).success).toBe(true);
    expect(ServiceAreaDistricts.safeParse(['NG1', 'NG1']).success).toBe(false);
    expect(ServiceAreaDistricts.safeParse(['nottingham']).success).toBe(false);
    expect(ServiceAreaDistricts.safeParse([]).success).toBe(false);
  });
});

describe('the cancellation terms in words', () => {
  it('says the captain’s terms by default: free until 48 hours, then the deposit is kept', () => {
    expect(cancellationWords(DEFAULT_CANCELLATION_POLICY)).toBe(
      'cancel more than 48 hours before your booked day and you get your full deposit back; inside 48 hours the deposit is kept',
    );
  });

  it('says a kept part, or a full refund, when the terms are those', () => {
    expect(cancellationWords({ freeHours: 24, after: 'keep_part', keptPence: 7_500 })).toBe(
      'cancel more than 24 hours before your booked day and you get your full deposit back; inside 24 hours we keep £75 of it to cover the slot',
    );
    expect(cancellationWords({ freeHours: 48, after: 'refund_all', keptPence: null })).toBe(
      'you get your full deposit back whenever you cancel',
    );
  });

  it('names a kept part exactly when part of the deposit is kept', () => {
    expect(CancellationPolicy.safeParse({ freeHours: 48, after: 'keep_part', keptPence: null }).success).toBe(
      false,
    );
    expect(
      CancellationPolicy.safeParse({ freeHours: 48, after: 'keep_deposit', keptPence: 500 }).success,
    ).toBe(false);
  });
});

describe('the house rules', () => {
  it('read each stored value over its default, ignoring one that is not valid', () => {
    expect(houseRulesFrom({})).toEqual(DEFAULT_HOUSE_RULES);
    expect(
      houseRulesFrom({
        'voice.emoji': 'none',
        'calls.offer_policy': 'every_new_job',
        'calls.offer_threshold_pence': 12_345,
        'calls.quote_call_line': 'yes',
      }),
    ).toEqual({ ...DEFAULT_HOUSE_RULES, emoji: 'none', callOffer: 'every_new_job' });
  });

  it('put the call rule and its threshold in the words the agent is given', () => {
    expect(houseRulesWords(DEFAULT_HOUSE_RULES)).toMatch(/more than about £300/);
    expect(houseRulesWords(DEFAULT_HOUSE_RULES)).toMatch(/A quote of £300 or more goes out offering a call/);
    const changed = houseRulesWords({
      emoji: 'none',
      callOffer: 'on_request',
      callThresholdPence: 50_000,
      quoteCallLine: false,
    });
    expect(changed).toMatch(/only when the customer asks/);
    expect(changed).toMatch(/Use no emoji at all/);
    expect(changed).toMatch(/A quote message offers no call/);
  });

  it('say an honest no to an address outside the area, naming where we work', () => {
    expect(outOfAreaWords('DE1', ['NG1', 'NG2', 'NG3'])).toBe(
      "Sorry, we don't cover DE1. We work in Nottingham postcodes NG1 to NG3, so we can't take this one on.",
    );
  });
});
