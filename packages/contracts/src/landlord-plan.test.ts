/**
 * The agreement's words match the plan's rules (HAO-568 piece 1: the captain kept 12 months with 14
 * days to cancel, and chose the first 50 homes' first month free). A landlord agrees to the words, so
 * they must name the same numbers the money code uses.
 */
import { describe, expect, it } from 'vitest';
import { FOUNDING_OFFER, homeMonthlyPence, LANDLORD_AGREEMENT, LANDLORD_PLAN } from './landlord-plan';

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
    expect(text).toContain(`£${LANDLORD_PLAN.roomFeePence / 100} a month more for each let room`);
  });

  it('prices a home at its joined price plus the fee it joined under for each let room after the first (HAO-1043)', () => {
    const { monthlyFeePence: price, roomFeePence: fee } = LANDLORD_PLAN;
    expect(homeMonthlyPence(price, fee, 1)).toBe(3000);
    expect(homeMonthlyPence(price, fee, 2)).toBe(3500);
    expect(homeMonthlyPence(price, fee, 6)).toBe(5500);
    expect(homeMonthlyPence(price, fee, 0)).toBe(3000);
    // No let rooms recorded: the home is let to one household.
    expect(homeMonthlyPence(price, fee, null)).toBe(3000);
  });

  it('keeps £30 for a shared house already on the plan, which joined under no room fee (the captain chose keep)', () => {
    expect(homeMonthlyPence(3000, 0, 6)).toBe(3000);
  });

  it('says a free home’s first visit waits for its first paid month (the captain chose to tell landlords)', () => {
    expect(text).toContain('A free home’s first visit is booked once its first month is paid.');
  });

  it('is a version after the one that said the first month is always paid on joining', () => {
    expect(LANDLORD_AGREEMENT.version).toBeGreaterThan(1);
  });

  it('is version 4, which joining waits to open on the captain approving its words, and no longer says night call-outs are not promised (HAO-765 piece 4)', () => {
    expect(LANDLORD_AGREEMENT.version).toBe(4);
    expect(LANDLORD_AGREEMENT.approvedOn).toBeNull();
    expect(text).toContain('£5 a month more for each let room after the first');
    expect(text).toContain('A home keeps the price it joined at');
    expect(text).not.toContain('We do not promise night call-outs');
    expect(text).toContain('send them to make the home safe');
    expect(text).toContain(`within your emergency limit`);
    expect(text).toContain('never send a handyman to a gas smell');
  });
});
