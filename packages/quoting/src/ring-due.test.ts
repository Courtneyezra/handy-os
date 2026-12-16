/**
 * When Ben rings (HAO-544, part 2): an hour after Book is tapped without paying, otherwise the next
 * working morning after the quote was opened, only in call hours (Monday to Friday, 8 AM to 6 PM);
 * nothing under the ring line or after the customer booked, said no to a call or asked not to be rung;
 * and a ring left to the end of the next call-hours day after the Book tap or first open lapses to the
 * desk's follow-up. December UK time is UTC.
 * Every expected time is typed from the days given: Monday 7 December 2026.
 */
import { ringState, type RingInput } from '@handy-os/domain';
import { callCalendar } from '@handy-os/scheduling';
import { describe, expect, it } from 'vitest';

const at = (iso: string) => new Date(iso);
const input = (over: Partial<RingInput>): RingInput => ({
  totalPence: 120_000,
  ringLinePence: 100_000,
  firstOpenedAt: at('2026-12-07T09:05:00Z'),
  bookTappedAt: null,
  settled: false,
  now: at('2026-12-08T08:00:00Z'),
  ...over,
});
const stateAt = (now: string, over: Partial<RingInput> = {}) =>
  ringState(input({ ...over, now: at(now) }), callCalendar);

describe('a customer who opened the quote and went quiet', () => {
  it('is rung from the next working morning, and not before', () => {
    expect(stateAt('2026-12-07T17:00:00Z')).toEqual({ state: 'waiting' });
    expect(stateAt('2026-12-08T07:59:00Z')).toEqual({ state: 'waiting' });
    expect(stateAt('2026-12-08T08:00:00Z')).toEqual({ state: 'due', dueAt: at('2026-12-08T08:00:00Z') });
  });

  it('opened on a Friday afternoon, is rung on Monday morning', () => {
    const opened = { firstOpenedAt: at('2026-12-11T16:00:00Z') };
    expect(stateAt('2026-12-12T09:00:00Z', opened)).toEqual({ state: 'waiting' });
    expect(stateAt('2026-12-14T08:00:00Z', opened)).toEqual({
      state: 'due',
      dueAt: at('2026-12-14T08:00:00Z'),
    });
  });

  it('is not rung before they have opened the quote', () => {
    expect(stateAt('2026-12-08T09:00:00Z', { firstOpenedAt: null })).toEqual({ state: 'waiting' });
  });
});

describe('a customer who tapped Book and did not pay', () => {
  const tapped = { bookTappedAt: at('2026-12-07T10:00:00Z') };

  it('is rung an hour later', () => {
    expect(stateAt('2026-12-07T10:59:00Z', tapped)).toEqual({ state: 'waiting' });
    expect(stateAt('2026-12-07T11:00:00Z', tapped)).toEqual({
      state: 'due',
      dueAt: at('2026-12-07T11:00:00Z'),
    });
  });

  it('who tapped at 4:59 PM, is rung at 5:59 PM and stays on the list until the next day ends', () => {
    const tapped = { bookTappedAt: at('2026-12-07T16:59:00Z') };
    expect(stateAt('2026-12-07T17:58:00Z', tapped)).toEqual({ state: 'waiting' });
    expect(stateAt('2026-12-07T17:59:00Z', tapped)).toEqual({
      state: 'due',
      dueAt: at('2026-12-07T17:59:00Z'),
    });
    expect(stateAt('2026-12-08T17:59:00Z', tapped).state).toBe('due');
    expect(stateAt('2026-12-08T18:00:00Z', tapped).state).toBe('lapsed');
  });

  it('who tapped near close, is rung when call hours open next', () => {
    const late = { bookTappedAt: at('2026-12-07T17:30:00Z') };
    expect(stateAt('2026-12-07T18:30:00Z', late)).toEqual({ state: 'waiting' });
    expect(stateAt('2026-12-08T08:00:00Z', late)).toEqual({
      state: 'due',
      dueAt: at('2026-12-08T08:00:00Z'),
    });
  });
});

describe('a ring Ben has not made', () => {
  it('lapses when the call-hours day it fell due on ends', () => {
    expect(stateAt('2026-12-08T17:59:00Z').state).toBe('due');
    expect(stateAt('2026-12-08T18:00:00Z')).toEqual({ state: 'lapsed', dueAt: at('2026-12-08T08:00:00Z') });
  });
});

describe('a ring after Book is tapped', () => {
  it('stays due through the next working day, and lapses when that day ends', () => {
    const tapped = { bookTappedAt: at('2026-12-07T10:00:00Z') };
    expect(stateAt('2026-12-07T18:00:00Z', tapped).state).toBe('due');
    expect(stateAt('2026-12-08T17:59:00Z', tapped).state).toBe('due');
    expect(stateAt('2026-12-08T18:00:00Z', tapped)).toEqual({
      state: 'lapsed',
      dueAt: at('2026-12-07T11:00:00Z'),
    });
  });
});

describe('a quote nobody is rung over', () => {
  it('is under the ring line', () => {
    expect(stateAt('2026-12-08T09:00:00Z', { totalPence: 99_999 })).toEqual({ state: 'off' });
    expect(stateAt('2026-12-08T09:00:00Z', { totalPence: 100_000 }).state).toBe('due');
  });

  it('is under the line and complex: still rung (captain on HAO-1136), unless the line is 0', () => {
    expect(stateAt('2026-12-08T09:00:00Z', { totalPence: 30_000, complex: true }).state).toBe('due');
    expect(stateAt('2026-12-08T09:00:00Z', { totalPence: 30_000, complex: true, ringLinePence: 0 })).toEqual({
      state: 'off',
    });
  });

  it('has no ring line: 0 is off', () => {
    expect(stateAt('2026-12-08T09:00:00Z', { ringLinePence: 0 })).toEqual({ state: 'off' });
  });

  it('is settled: booked, declined, or the customer asked not to be rung', () => {
    expect(stateAt('2026-12-08T09:00:00Z', { settled: true })).toEqual({ state: 'off' });
  });
});

describe('a customer who asked out of hours for a call at another time (the 7 Dec 2026 follow-up to HAO-554)', () => {
  const asked = (iso: string) => ({ firstOpenedAt: null, askedAt: at(iso) });

  it('is rung when call hours next open, with no hesitation needed', () => {
    const evening = asked('2026-12-07T19:00:00Z');
    expect(stateAt('2026-12-07T19:30:00Z', evening)).toEqual({ state: 'waiting' });
    expect(stateAt('2026-12-08T07:59:00Z', evening)).toEqual({ state: 'waiting' });
    expect(stateAt('2026-12-08T08:00:00Z', evening)).toEqual({
      state: 'due',
      dueAt: at('2026-12-08T08:00:00Z'),
    });
  });

  it('who asked on a Saturday, is rung on Monday morning and the ring lapses that evening', () => {
    const saturday = asked('2026-12-12T10:00:00Z');
    expect(stateAt('2026-12-12T12:00:00Z', saturday)).toEqual({ state: 'waiting' });
    expect(stateAt('2026-12-14T17:59:00Z', saturday).state).toBe('due');
    expect(stateAt('2026-12-14T18:00:00Z', saturday).state).toBe('lapsed');
  });

  it('is not rung under the line or once settled', () => {
    const evening = asked('2026-12-07T19:00:00Z');
    expect(stateAt('2026-12-08T09:00:00Z', { ...evening, totalPence: 99_999 })).toEqual({ state: 'off' });
    expect(stateAt('2026-12-08T09:00:00Z', { ...evening, settled: true })).toEqual({ state: 'off' });
  });
});
