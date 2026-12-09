/**
 * The agreement's words match the plan's rules (HAO-568 piece 1: the captain kept 12 months with 14
 * days to cancel, and chose the first 50 homes' first month free). A landlord agrees to the words, so
 * they must name the same numbers the money code uses.
 */
import { describe, expect, it } from 'vitest';
import { FOUNDING_OFFER, LANDLORD_AGREEMENT, LANDLORD_PLAN } from './landlord-plan';

const text = LANDLORD_AGREEMENT.sections
  .flatMap((section) => [section.title, ...section.paragraphs, ...(section.points ?? [])])
  .join('\n');

describe('the landlord agreement', () => {
  it('names the minimum months, the days to cancel and the founding offer as the plan has them', () => {
    expect(text).toContain(`at least ${LANDLORD_PLAN.minimumMonths} months`);
    expect(text).toContain(`within ${LANDLORD_PLAN.coolingOffDays} days of joining`);
    expect(text).toContain(
      `The first ${FOUNDING_OFFER.homes} homes to join the plan have their first month free`,
    );
    expect(text).toContain(`£${LANDLORD_PLAN.monthlyFeePence / 100} a month`);
  });

  it('says a free home’s first visit waits for its first paid month (the captain chose to tell landlords)', () => {
    expect(text).toContain('A free home’s first visit is booked once its first month is paid.');
  });

  it('is a version after the one that said the first month is always paid on joining', () => {
    expect(LANDLORD_AGREEMENT.version).toBeGreaterThan(1);
  });

  it('is version 3, approved on 9 December 2026, and no longer says night call-outs are not promised (HAO-765 piece 4)', () => {
    expect(LANDLORD_AGREEMENT.version).toBe(3);
    expect(LANDLORD_AGREEMENT.approvedOn).toBe('2026-12-09');
    expect(text).not.toContain('We do not promise night call-outs');
    expect(text).toContain('send them to make the home safe');
    expect(text).toContain(`within your emergency limit`);
    expect(text).toContain('never send a handyman to a gas smell');
  });
});
