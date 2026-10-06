/**
 * The rules that decide whether a standing week is offered, and what a hand-typed day does to it.
 * Lifted with the module from handyservices-app (`server/lib/standing-availability.test.ts`). Two of
 * these carry the weight:
 *
 *  - A HOLIDAY REMOVES A DAY THE STANDING WEEK OFFERS. It is asserted against a week that really is
 *    published, so the test cannot pass by both paths being shut.
 *  - THE CONFIRMATION GATE REFUSES THE RIGHT THING AND ONLY THAT. Every refusal has a near miss
 *    beside it (the same row with the one missing thing supplied), so a gate that refused everything
 *    could not pass this file.
 */
import { describe, expect, it } from 'vitest';
import {
  offerForDay,
  readStandingWeek,
  STANDING_REVIEW_DAYS,
  standingDayPublishable,
  type StandingDayRow,
} from './standing-availability';

const NOW = new Date('2026-09-26T10:00:00Z');
const daysBefore = (n: number) => new Date(NOW.getTime() - n * 24 * 60 * 60 * 1000);

/** A confirmed, active Wednesday. */
const day = (over: Partial<StandingDayRow> = {}): StandingDayRow => ({
  dayOfWeek: 3,
  startTime: '08:00',
  endTime: '17:00',
  isActive: true,
  confirmedBy: 'system:test',
  confirmedAt: daysBefore(2),
  ...over,
});

describe('the two paths: a hand-typed day against a published standing week', () => {
  it('the standing week offers a day when nothing is typed for it', () => {
    const week = readStandingWeek([day()], {}, NOW);
    expect(week.state).toBe('published');
    const offer = offerForDay({ typed: null, standing: week.publishableDays.get(3) });
    expect(offer).toMatchObject({ offered: true, basis: 'standing_pattern' });
    expect(offer.window).toEqual({ startTime: '08:00', endTime: '17:00' });
  });

  it('a holiday removes a day the standing week offers: it does not fall through to the pattern', () => {
    const week = readStandingWeek([day()], {}, NOW);
    const standing = week.publishableDays.get(3);
    expect(standing).toBeDefined(); // the pattern really is offering this day

    const offer = offerForDay({ typed: { isAvailable: false, startTime: null, endTime: null }, standing });

    expect(offer.offered).toBe(false);
    expect(offer.basis).toBe('holiday');
    expect(offer.window).toBeUndefined();
  });

  it('a holiday wins even when its own window would have covered the day', () => {
    const week = readStandingWeek([day()], {}, NOW);
    const offer = offerForDay({
      typed: { isAvailable: false, startTime: '08:00', endTime: '17:00' },
      standing: week.publishableDays.get(3),
    });
    expect(offer.offered).toBe(false);
    expect(offer.basis).toBe('holiday');
  });

  it('a typed available day opens a day the standing week does not offer, and its window wins', () => {
    const week = readStandingWeek([day({ isActive: false })], {}, NOW);
    expect(week.publishableDays.has(3)).toBe(false);
    const offer = offerForDay({
      typed: { isAvailable: true, startTime: '13:00', endTime: '17:00' },
      standing: week.publishableDays.get(3),
    });
    expect(offer).toMatchObject({ offered: true, basis: 'typed_day' });
    expect(offer.window).toEqual({ startTime: '13:00', endTime: '17:00' });
  });

  it('neither path open offers nothing', () => {
    expect(offerForDay({ typed: null, standing: null })).toEqual({ offered: false, basis: 'nothing' });
  });
});

describe('correctness before activation: the confirmation gate, each refusal with its near miss', () => {
  it('refuses an active day nobody vouched for', () => {
    expect(standingDayPublishable(day({ confirmedBy: null, confirmedAt: null }))).toMatchObject({
      publishable: false,
      refusal: 'not_confirmed',
    });
  });

  it('near miss: the same day with a vouch is published', () => {
    expect(standingDayPublishable(day())).toMatchObject({ publishable: true });
  });

  it('refuses a vouch that names nobody, and one with no time on it', () => {
    expect(standingDayPublishable(day({ confirmedBy: null })).refusal).toBe('not_confirmed');
    expect(standingDayPublishable(day({ confirmedAt: null })).refusal).toBe('not_confirmed');
    expect(standingDayPublishable(day({ confirmedAt: 'not a date' })).refusal).toBe('not_confirmed');
  });

  it('refuses an inactive day however well vouched for', () => {
    expect(standingDayPublishable(day({ isActive: false }))).toMatchObject({
      publishable: false,
      refusal: 'day_inactive',
    });
  });

  it('refuses everything for a retired handyman, and publishes for one still with the business', () => {
    expect(standingDayPublishable(day(), { engaged: false })).toMatchObject({
      publishable: false,
      refusal: 'contractor_retired',
    });
    expect(standingDayPublishable(day(), { engaged: true }).publishable).toBe(true);
    // A lookup that answered nothing must not empty the diary.
    expect(standingDayPublishable(day(), {}).publishable).toBe(true);
    expect(standingDayPublishable(day(), { engaged: null }).publishable).toBe(true);
  });

  it('accepts a confirmation time that arrived as a string', () => {
    expect(standingDayPublishable(day({ confirmedAt: daysBefore(1).toISOString() })).publishable).toBe(true);
  });
});

describe('the week as a whole: what the people who keep it honest are told', () => {
  it('published, with the day windows and the age of the weakest vouch', () => {
    const week = readStandingWeek(
      [day({ dayOfWeek: 1, confirmedAt: daysBefore(30) }), day({ dayOfWeek: 2, confirmedAt: daysBefore(3) })],
      {},
      NOW,
    );
    expect(week.state).toBe('published');
    expect([...week.publishableDays.keys()].sort()).toEqual([1, 2]);
    expect(week.ageDays).toBe(30); // the oldest confirmation, not the newest
    expect(week.isStale).toBe(false);
  });

  it('a duplicate weekday is offered by its publishable row, whichever order the rows come in', () => {
    const published = day({ startTime: '09:00', endTime: '15:00' });
    for (const other of [day({ isActive: false }), day({ confirmedBy: null, confirmedAt: null })]) {
      for (const rows of [
        [other, published],
        [published, other],
      ]) {
        expect(readStandingWeek(rows, {}, NOW).publishableDays.get(3)).toEqual({
          startTime: '09:00',
          endTime: '15:00',
        });
      }
    }
  });

  it('no rows at all is never_published', () => {
    const week = readStandingWeek([], {}, NOW);
    expect(week.state).toBe('never_published');
    expect(week.publishableDays.size).toBe(0);
    expect(week.ageDays).toBeNull();
    expect(week.isStale).toBe(false);
  });

  it('rows that exist and are all inactive is switched_off', () => {
    const week = readStandingWeek(
      [day({ isActive: false }), day({ dayOfWeek: 4, isActive: false })],
      {},
      NOW,
    );
    expect(week.state).toBe('switched_off');
    expect(week.publishableDays.size).toBe(0);
  });

  it('active rows with no vouch is unconfirmed, and offers nothing', () => {
    const week = readStandingWeek([day({ confirmedBy: null, confirmedAt: null })], {}, NOW);
    expect(week.state).toBe('unconfirmed');
    expect(week.publishableDays.size).toBe(0);
  });

  it('a retired handyman reads retired whatever the rows say', () => {
    const week = readStandingWeek([day()], { engaged: false }, NOW);
    expect(week.state).toBe('retired');
    expect(week.publishableDays.size).toBe(0);
  });

  it('a stale week keeps offering and is flagged: it never withdraws itself', () => {
    const week = readStandingWeek([day({ confirmedAt: daysBefore(STANDING_REVIEW_DAYS + 1) })], {}, NOW);
    expect(week.isStale).toBe(true);
    expect(week.state).toBe('published');
    expect(week.publishableDays.has(3)).toBe(true); // the day is still offered
  });

  it('the review boundary is inclusive: exactly STANDING_REVIEW_DAYS old is not yet stale', () => {
    const week = readStandingWeek([day({ confirmedAt: daysBefore(STANDING_REVIEW_DAYS) })], {}, NOW);
    expect(week.ageDays).toBe(STANDING_REVIEW_DAYS);
    expect(week.isStale).toBe(false);
  });

  it('reports who last touched the week, counting rows that are switched off', () => {
    const week = readStandingWeek(
      [
        day({ dayOfWeek: 1, confirmedBy: 'system:first', confirmedAt: daysBefore(9) }),
        day({ dayOfWeek: 6, isActive: false, confirmedBy: 'system:second', confirmedAt: daysBefore(1) }),
      ],
      {},
      NOW,
    );
    expect(week.lastConfirmedBy).toBe('system:second');
    expect(week.lastConfirmedAt).toEqual(daysBefore(1));
    expect(week.publishableDays.has(1)).toBe(true);
    expect(week.publishableDays.has(6)).toBe(false);
  });

  it('a row with no weekday cannot publish a day', () => {
    const week = readStandingWeek([day({ dayOfWeek: null })], {}, NOW);
    expect(week.publishableDays.size).toBe(0);
    expect(week.state).toBe('unconfirmed'); // it is active, so it is not "switched off"
  });
});
