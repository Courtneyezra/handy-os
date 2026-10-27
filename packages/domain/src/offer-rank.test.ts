import { describe, expect, it } from 'vitest';
import {
  FILL_FIRST_RANK_WEIGHTS,
  offerRankScore,
  rankForOffer,
  rankingWeights,
  routeFit,
  SHARED_RANK_WEIGHTS,
  type OfferRankInput,
} from './offer-rank';

interface Handyman extends OfferRankInput {
  name: string;
}
const order = (handymen: Handyman[]) => rankForOffer(handymen, (h) => h).map(({ item }) => item.name);
const h = (
  name: string,
  routeFit: number,
  rating: number | null = null,
  daysSinceLastJob: number | null = null,
): Handyman => ({ name, routeFit, rating, daysSinceLastJob });

const SCALE = { dayAimPence: 20_000, maxDriveMinutes: 25 };

describe('route fit', () => {
  it('is how close his best day comes to the aim, and how little driving the job adds', () => {
    expect(routeFit({ aimGapPence: 0, addedDriveMinutes: 0, fits: true }, SCALE)).toBe(1);
    expect(routeFit({ aimGapPence: 20_000, addedDriveMinutes: 25, fits: true }, SCALE)).toBe(0);
    expect(routeFit({ aimGapPence: 2_500, addedDriveMinutes: 5, fits: true }, SCALE)).toBeCloseTo(0.86);
    expect(routeFit({ aimGapPence: 0, addedDriveMinutes: 0, fits: false }, SCALE)).toBe(0);
  });
});

describe('who is asked first (PRD requirement 15)', () => {
  it('keeps the routed-day order when nothing else separates them', () => {
    expect(order([h('a', 0.5), h('b', 0.5), h('c', 0.5)])).toEqual(['a', 'b', 'c']);
  });

  it('fairness: of two whose days take the job about as well, the one who had work least recently goes first', () => {
    expect(order([h('a', 0.5, null, 0), h('b', 0.45, null, 14)])).toEqual(['b', 'a']);
    // A day's difference in the wait does not outweigh a real difference in fit.
    expect(order([h('a', 0.5, null, 6), h('b', 0.4, null, 7)])).toEqual(['a', 'b']);
  });

  it('fairness never overturns a day the job clearly fits better', () => {
    // a's day is nearly full with the job; b's is empty. a was given a job today.
    expect(order([h('a', 0.875, null, 0), h('b', 0.125, null, null)])).toEqual(['a', 'b']);
  });

  it('rating: a well-rated handyman goes before a poorly rated one whose day fits about as well', () => {
    expect(order([h('poor', 0.6, 1), h('good', 0.5, 5)])).toEqual(['good', 'poor']);
    expect(order([h('poor', 0.9, 1), h('good', 0.3, 5)])).toEqual(['poor', 'good']);
  });

  it('never having had a job counts as the longest wait, and an unrated handyman as the middle', () => {
    expect(offerRankScore({ routeFit: 1, rating: null, daysSinceLastJob: null })).toEqual({
      route: 1,
      rating: 0.5,
      fairness: 1,
      total: 0.875,
    });
  });

  it('weighs route, rating and fairness at 0.6, 0.25 and 0.15', () => {
    const handymen = [h('a', 1, 5, 0), h('b', 0.5, 1, 3), h('c', 0, 3, 10)];
    expect(order(handymen)).toEqual(['a', 'b', 'c']);
    expect(offerRankScore(handymen[0]!)).toMatchObject({ total: 0.85 });
    expect(offerRankScore(handymen[1]!)).toMatchObject({ total: 0.332143 });
    expect(offerRankScore(handymen[2]!)).toMatchObject({ total: 0.232143 });
  });
});

describe('fill first while work is thin (hos-day-packer-strategy, step 1)', () => {
  it('weighs fairness at nothing below the threshold, and as shared at or above it', () => {
    expect(rankingWeights(0)).toEqual(FILL_FIRST_RANK_WEIGHTS);
    expect(rankingWeights(0.59)).toEqual(FILL_FIRST_RANK_WEIGHTS);
    expect(rankingWeights(0.6)).toEqual(SHARED_RANK_WEIGHTS);
    expect(rankingWeights(0.9, 95)).toEqual(FILL_FIRST_RANK_WEIGHTS);
    expect(FILL_FIRST_RANK_WEIGHTS).toEqual({ route: 0.75, rating: 0.25, fairness: 0 });
  });

  it('gives the job to the handyman whose day it fills, however long the other has waited', () => {
    const fills = h('fills', 0.58, 4, 0);
    const waited = h('waited', 0.35, 4, null);
    expect(
      rankForOffer([waited, fills], (x) => x, FILL_FIRST_RANK_WEIGHTS).map(({ item }) => item.name),
    ).toEqual(['fills', 'waited']);
    // Shared, the same fairness gap overturns a modest difference in fit.
    expect(order([h('fills', 0.4, 4, 0), h('waited', 0.35, 4, null)])).toEqual(['waited', 'fills']);
    expect(
      rankForOffer(
        [h('fills', 0.4, 4, 0), h('waited', 0.35, 4, null)],
        (x) => x,
        FILL_FIRST_RANK_WEIGHTS,
      ).map(({ item }) => item.name),
    ).toEqual(['fills', 'waited']);
  });
});
