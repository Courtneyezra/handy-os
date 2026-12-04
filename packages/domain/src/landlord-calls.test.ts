/**
 * Who Ben rings next among his landlords. The intent is change 1 of the approved landlord plan
 * (homes): first those to ring after joining, after the first finished repair, then every three months.
 */
import { describe, expect, it } from 'vitest';
import { byNextCall, nextLandlordCall } from './landlord-calls';

const day = (iso: string) => new Date(`${iso}T10:00:00Z`);
const joinedAt = day('2026-08-01');

describe('the next call to a landlord', () => {
  it('is due from the day they joined until Ben has spoken to them', () => {
    expect(nextLandlordCall({ joinedAt, firstRepairDoneAt: null, lastSpokeAt: null })).toEqual({
      dueAt: joinedAt,
      why: 'joined',
    });
  });

  it('is due once their first repair is finished after the last call', () => {
    expect(
      nextLandlordCall({ joinedAt, firstRepairDoneAt: day('2026-09-10'), lastSpokeAt: day('2026-08-02') }),
    ).toEqual({ dueAt: day('2026-09-10'), why: 'first_repair' });
  });

  it('falls three months after the last call, on the month’s last day where it is shorter', () => {
    expect(
      nextLandlordCall({ joinedAt, firstRepairDoneAt: day('2026-09-10'), lastSpokeAt: day('2026-11-30') }),
    ).toEqual({ dueAt: day('2027-02-28'), why: 'quarterly' });
  });

  it('puts the longest waiting first', () => {
    const later = { dueAt: day('2027-01-01'), why: 'quarterly' as const };
    const waiting = { dueAt: day('2026-09-01'), why: 'joined' as const };
    expect([later, waiting].sort(byNextCall)).toEqual([waiting, later]);
  });
});
