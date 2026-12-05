/**
 * The founder's ruling 159 (big is "£500 or more"; complex is 5+ lines, 2+ days, a survey needed or
 * 5+ separate jobs) and the approved plan that adds area work with no measurements.
 */
import { describe, expect, it } from 'vitest';
import { givesAreaMeasurement, reviewReasons, type ReviewHoldInput } from './review-hold';

const tap = { category: 'plumbing_minor', description: 'Replace the leaking kitchen tap' };

const smallJob: ReviewHoldInput = {
  pricePence: 20_000,
  moneyLinePence: 50_000,
  lines: [tap],
  onSiteMinutes: 90,
  dayMinutes: 480,
  surveyNeeded: false,
  separateJobs: 1,
  customerWords: ['The kitchen tap is dripping.'],
};

const reasonsFor = (change: Partial<ReviewHoldInput>) => reviewReasons({ ...smallJob, ...change });

describe('which prices a person checks before they go', () => {
  it('lets a £200 one-line job sell at once', () => {
    expect(reviewReasons(smallJob)).toEqual([]);
  });

  it('checks a price at the money line or above it', () => {
    expect(reasonsFor({ pricePence: 49_999 })).toEqual([]);
    expect(reasonsFor({ pricePence: 50_000 })).toEqual(['over_money_line']);
    expect(reasonsFor({ pricePence: 60_000, moneyLinePence: 75_000 })).toEqual([]);
  });

  it('checks five lines or more', () => {
    expect(reasonsFor({ lines: [tap, tap, tap, tap] })).toEqual([]);
    expect(reasonsFor({ lines: [tap, tap, tap, tap, tap] })).toEqual(['many_lines']);
  });

  it('checks work that does not fit one day', () => {
    expect(reasonsFor({ onSiteMinutes: 480 })).toEqual([]);
    expect(reasonsFor({ onSiteMinutes: 481 })).toEqual(['two_days']);
  });

  it('checks a job that needs a survey', () => {
    expect(reasonsFor({ surveyNeeded: true })).toEqual(['survey_needed']);
  });

  it('checks five separate jobs or more', () => {
    expect(reasonsFor({ separateJobs: 4 })).toEqual([]);
    expect(reasonsFor({ separateJobs: 5 })).toEqual(['many_jobs']);
  });

  it('gives every reason that applies', () => {
    expect(reasonsFor({ pricePence: 90_000, onSiteMinutes: 900, surveyNeeded: true })).toEqual([
      'over_money_line',
      'two_days',
      'survey_needed',
    ]);
  });
});

describe('area work with no measurements', () => {
  const floor = { category: 'flooring', description: 'Lay new laminate in the lounge' };
  const splashback = { category: 'tiling', description: 'Tile the kitchen splashback' };

  it('is checked when nobody gave its size', () => {
    expect(reasonsFor({ lines: [floor] })).toEqual(['unmeasured_area']);
    expect(reasonsFor({ lines: [splashback] })).toEqual(['unmeasured_area']);
    expect(
      reasonsFor({ lines: [{ category: 'carpentry', description: 'Replace the flooring in the hall' }] }),
    ).toEqual(['unmeasured_area']);
  });

  it('is not checked when the customer or the line gives its size', () => {
    expect(reasonsFor({ lines: [floor], customerWords: ['The lounge is about 4m x 3.5m'] })).toEqual([]);
    expect(reasonsFor({ lines: [{ ...splashback, description: 'Tile 2.4 sqm of splashback' }] })).toEqual([]);
  });

  it('still asks for the size when only the tile size is given', () => {
    expect(reasonsFor({ lines: [splashback], customerWords: ['The tiles are 600 x 600mm'] })).toEqual([
      'unmeasured_area',
    ]);
  });

  it('leaves a single tile repair to sell at once', () => {
    expect(
      reasonsFor({ lines: [{ category: 'tiling', description: 'Replace one cracked floor tile' }] }),
    ).toEqual([]);
  });

  it.each([
    '12m2',
    'about 12 m²',
    '9.5sqm',
    '20 sq ft',
    '14 square metres',
    '3 x 4 metres',
    '3.2m by 2m',
    '10ft x 8ft',
    // "A size said aloud counts as a measurement": the first is a video's reading of invented footage.
    "He wants raking out and regrouting I'd say about two square meters of it.",
    'about twenty five square metres',
    'half a square metre',
    'two and a half metres squared',
    'three by four metres',
  ])('reads %s as a measurement', (words) => {
    expect(givesAreaMeasurement(words)).toBe(true);
  });

  it.each([
    'a 2 m worktop',
    '600x600mm tiles',
    '3 x 4',
    'call me by 3 pm',
    'flat 2, 30 Mill Road',
    "It's about three metres.",
    'one or two square tiles have cracked',
  ])('does not read %s as a measurement', (words) => {
    expect(givesAreaMeasurement(words)).toBe(false);
  });
});
