/** The service area and cancellation terms in the words customers are told. */
import { describe, expect, it } from 'vitest';
import {
  areaPostcodeWords,
  areaSummaryWords,
  DEFAULT_SERVICE_AREAS,
  CancellationPolicy,
  cancellationWords,
  DEFAULT_CANCELLATION_POLICY,
  DEFAULT_HOUSE_RULES,
  houseRulesFrom,
  GOOGLE_PLACE_ID_PATTERN,
  isProfileReviewUrl,
  reviewUrlForPlace,
  houseRulesWords,
  outOfAreaWords,
  QUOTE_CALL_LINE,
  ServiceAreas,
} from './settings';

describe('the service area in words', () => {
  it('names each area with its runs of districts, in the order the areas are set', () => {
    expect(
      areaPostcodeWords([
        { name: 'Nottingham', districts: ['NG1', 'NG2', 'NG3', 'NG7', 'NG9', 'NG10'], places: [] },
        { name: 'Derby', districts: ['DE7', 'DE72'], places: [] },
      ]),
    ).toBe('Nottingham postcodes NG1 to NG3, NG7, NG9 and NG10, and Derby postcodes DE7 and DE72');
    expect(areaPostcodeWords([{ name: 'Nottingham', districts: ['NG5'], places: [] }])).toBe(
      'Nottingham postcodes NG5',
    );
    expect(areaPostcodeWords([{ name: 'Long Eaton', districts: ['NG10', 'DE72'], places: [] }])).toBe(
      'Long Eaton postcodes NG10 and DE72',
    );
  });

  it('tells customers the default areas with a few of their places, each area in turn', () => {
    expect(areaSummaryWords(DEFAULT_SERVICE_AREAS)).toBe(
      'Nottingham, Derby and the surrounding areas, including Beeston, Allestree, West Bridgford, Mickleover, Arnold, Littleover, Carlton and Darley Abbey',
    );
    expect(areaSummaryWords([{ name: 'Nottingham', districts: ['NG1'], places: [] }])).toBe(
      'Nottingham and the surrounding areas',
    );
  });

  it('says the out-of-area line from the same areas', () => {
    expect(outOfAreaWords('LN1', [{ name: 'Nottingham', districts: ['NG1', 'NG3'], places: [] }])).toBe(
      "Sorry, we don't cover LN1. We work in Nottingham postcodes NG1 and NG3, so we can't take this one on.",
    );
  });

  it('holds areas to a name, real districts and named places', () => {
    expect(ServiceAreas.safeParse(DEFAULT_SERVICE_AREAS).success).toBe(true);
    expect(
      ServiceAreas.safeParse([{ name: 'Derby', districts: ['DE23'], places: ['Mickleover'] }]).success,
    ).toBe(true);
    // A district is an outward code in capitals; an area needs at least one.
    expect(ServiceAreas.safeParse([{ name: 'Derby', districts: ['de23'], places: [] }]).success).toBe(false);
    expect(ServiceAreas.safeParse([{ name: 'Derby', districts: ['Derby'], places: [] }]).success).toBe(false);
    expect(ServiceAreas.safeParse([{ name: 'Derby', districts: [], places: ['Mickleover'] }]).success).toBe(
      false,
    );
    // No areas, an area named twice, a blank name or a place with no letters.
    expect(ServiceAreas.safeParse([]).success).toBe(false);
    expect(
      ServiceAreas.safeParse([
        { name: 'Derby', districts: ['DE1'], places: [] },
        { name: 'derby', districts: ['DE3'], places: [] },
      ]).success,
    ).toBe(false);
    expect(ServiceAreas.safeParse([{ name: ' ', districts: ['DE1'], places: [] }]).success).toBe(false);
    expect(ServiceAreas.safeParse([{ name: 'Derby', districts: ['DE1'], places: ['123'] }]).success).toBe(
      false,
    );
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
        'calls.ring_line_pence': 99_999,
      }),
    ).toEqual({ ...DEFAULT_HOUSE_RULES, emoji: 'none', callOffer: 'every_new_job' });
  });

  it('ring Ben from £1,000 unless the founder moves the line, and from nothing when it is 0', () => {
    // HAO-544: the captain chose £1,000 as the ring line.
    expect(houseRulesFrom({}).ringLinePence).toBe(100_000);
    expect(houseRulesFrom({ 'calls.ring_line_pence': 50_000 }).ringLinePence).toBe(50_000);
    expect(houseRulesFrom({ 'calls.ring_line_pence': 0 }).ringLinePence).toBe(0);
  });

  it('put the call rule and its threshold in the words the agent is given', () => {
    expect(houseRulesWords(DEFAULT_HOUSE_RULES)).toMatch(/when the chat can't get there/);
    expect(houseRulesWords(DEFAULT_HOUSE_RULES)).toMatch(/A quote of £300 or more goes out offering a call/);
    const changed = houseRulesWords({
      emoji: 'none',
      callOffer: 'on_request',
      callThresholdPence: 50_000,
      quoteCallLine: false,
      ringLinePence: 0,
    });
    expect(changed).toMatch(/only when the customer asks/);
    expect(changed).toMatch(/Use no emoji at all/);
    expect(changed).toMatch(/A quote message offers no call/);
  });

  it('have a customer who takes up a big quote’s call offered the desk’s own call (the owner’s rule)', () => {
    const words = houseRulesWords(DEFAULT_HOUSE_RULES);
    expect(QUOTE_CALL_LINE).toBe("If it helps to talk it through, just reply here and we'll arrange a call.");
    expect(words).toMatch(
      /A customer who takes it up is asking for a call: offer it with offer_call, in the words it gives\./,
    );
  });

  it('say an honest no to an address outside the area, naming where we work', () => {
    expect(
      outOfAreaWords('DE1', [{ name: 'Nottingham', districts: ['NG1', 'NG2', 'NG3'], places: [] }]),
    ).toBe(
      "Sorry, we don't cover DE1. We work in Nottingham postcodes NG1 to NG3, so we can't take this one on.",
    );
  });
});

// HAO-725 part review-ask: the profile is Handy Services, Radford (Maps place 0x4879c102572baf41:0x71a831b9eb6dc1a4).
describe('a business’s Google review address', () => {
  const place = 'ChIJQa8rVwLBeUgRpMFt67kxqHE';
  const url = 'https://search.google.com/local/writereview?placeid=ChIJQa8rVwLBeUgRpMFt67kxqHE';

  it('is built from the place id, and only that address passes for it', () => {
    expect(reviewUrlForPlace(place)).toBe(url);
    expect(reviewUrlForPlace(null)).toBeNull();
    expect(GOOGLE_PLACE_ID_PATTERN.test(place)).toBe(true);
    expect(GOOGLE_PLACE_ID_PATTERN.test('not a place id')).toBe(false);
    expect(isProfileReviewUrl(`${url}&source=sms`, place)).toBe(true);
    for (const other of [
      'https://g.page/r/CaTBbeu5MahxEBM/review',
      'https://search.google.com/local/writereview?placeid=ChIJOther',
      `http://search.google.com/local/writereview?placeid=${place}`,
      'https://www.google.com/maps/place/Handy+Services',
      `https://search.google.com:8443/local/writereview?placeid=${place}`,
      `${url}&placeid=ChIJOther`,
      `https://user@search.google.com/local/writereview?placeid=${place}`,
      'not a link',
    ])
      expect(isProfileReviewUrl(other, place), other).toBe(false);
  });

  it('recognizes nothing for a business with no place id', () => {
    expect(isProfileReviewUrl(url, null)).toBe(false);
  });
});
