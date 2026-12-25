/**
 * A quote states one guarantee: the quote page's Handy Guarantee, put right free within
 * QUOTE_GUARANTEE_MONTHS months (ruling 140). The engine's claims offered a "90-day workmanship
 * guarantee" beside it, which a draft written by the engine could show in its Included list.
 */
import { QUOTE_GUARANTEE_MONTHS } from '@handy-os/contracts';
import { describe, expect, it } from 'vitest';
import { namesAnotherGuaranteePeriod } from './guarantee';
import { APPROVED_CLAIMS } from './pricing-model';

it('offers the guarantee among the approved claims at the quote page’s months, and no other', () => {
  expect(APPROVED_CLAIMS.filter((claim) => /guarantee|warrant/i.test(claim))).toEqual([
    `${QUOTE_GUARANTEE_MONTHS}-month workmanship guarantee`,
  ]);
});

describe('words that name a guarantee period other than the Handy Guarantee’s', () => {
  it.each([
    '90-day workmanship guarantee',
    'Backed by our 90 day guarantee',
    'All our work is guaranteed for 90 days',
    'Every repair comes with a six-month warranty',
    'A 2-year guarantee on the work',
  ])('include "%s"', (words) => {
    expect(namesAnotherGuaranteePeriod(words)).toBe(true);
  });

  it.each([
    '12-month workmanship guarantee',
    'Put right free under our 12-month guarantee',
    'Guaranteed for 12 months from the day of the job',
    'A one-year guarantee on the work',
    'Scheduled within 48-72 hours',
    'Same-week scheduling',
    'Emergency same-day available',
    'Fixed price — no surprises',
    'We can get this done in one visit, fixed price so no surprises.',
  ])('do not include "%s"', (words) => {
    expect(namesAnotherGuaranteePeriod(words)).toBe(false);
  });
});
