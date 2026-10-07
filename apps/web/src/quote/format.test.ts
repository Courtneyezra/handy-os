/** How the quote page says an amount, a day, a booking and the time left on a price. */
import { describe, expect, it } from 'vitest';
import {
  bookingLabel,
  clockLabel,
  countdownLabel,
  dayLabel,
  durationLabel,
  pounds,
  ukDayOf,
  whatsappLink,
} from './format';

const at = (iso: string) => new Date(iso);

describe('how a customer reads a quote', () => {
  it('says a price in pounds, and the pence only when there are some', () => {
    expect([20400, 19788, 612, 0].map(pounds)).toEqual(['£204', '£197.88', '£6.12', '£0']);
    expect(pounds(1_000_000)).toBe('£10,000');
  });

  it('says a calendar day without letting a timezone move it', () => {
    expect(dayLabel('2026-10-07')).toBe('Wed 7 Oct');
    expect(dayLabel('2026-10-08')).toBe('Thu 8 Oct');
  });

  it('says a booking as one part of a day, or as a run of days', () => {
    expect(bookingLabel(['2026-10-07'], 'am')).toBe('Wed 7 Oct, morning');
    expect(bookingLabel(['2026-10-08'], 'full_day')).toBe('Thu 8 Oct, all day');
    expect(bookingLabel(['2026-10-07', '2026-10-08'], 'am')).toBe('Wed 7 Oct to Thu 8 Oct (2 days)');
    expect(bookingLabel([], 'am')).toBe('');
  });

  it('counts down a price lock, and never goes backwards', () => {
    const now = at('2026-10-06T10:00:00Z');
    expect(countdownLabel('2026-10-08T10:00:00Z', now)).toBe('48h 0m');
    expect(countdownLabel('2026-10-06T10:12:05Z', now)).toBe('12:05');
    expect(countdownLabel('2026-10-06T10:00:00Z', now)).toBe('00:00');
    expect(countdownLabel('2026-10-06T09:00:00Z', now)).toBe('00:00');
  });

  it('says a moment on the UK clock, and a working time the way a person would', () => {
    // October: the UK is an hour ahead of UTC.
    expect(clockLabel('2026-10-06T10:20:00Z')).toBe('11:20');
    expect(clockLabel('2026-12-01T09:30:00Z')).toBe('09:30');
    expect([45, 60, 90, 180].map(durationLabel)).toEqual([
      'about 45 minutes',
      'about 1 hour',
      'about 1.5 hours',
      'about 3 hours',
    ]);
  });

  it('links to WhatsApp by the digits of the number, and fills in what she is asking', () => {
    expect(whatsappLink('+447700900123')).toBe('https://wa.me/447700900123');
    expect(whatsappLink('+44 7700 900123', 'I would like to change the date')).toBe(
      'https://wa.me/447700900123?text=I%20would%20like%20to%20change%20the%20date',
    );
  });

  it('names today in the UK, including after midnight there', () => {
    expect(ukDayOf(at('2026-10-06T10:00:00Z'))).toBe('2026-10-06');
    expect(ukDayOf(at('2026-10-06T23:30:00Z'))).toBe('2026-10-07');
  });
});
