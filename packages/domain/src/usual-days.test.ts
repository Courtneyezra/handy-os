/**
 * A standing week said on one line.
 *
 * Intent (approved plan for evening work): the week a handyman is asked to confirm names his
 * evenings, and with the evening on his daytime hours count only up to 6pm.
 */
import { describe, expect, it } from 'vitest';
import { usualDaysWords } from './usual-days';

const day = (dayOfWeek: number, over: { endTime?: string; isActive?: boolean; evening?: boolean } = {}) => ({
  dayOfWeek,
  startTime: '09:00',
  endTime: '17:00',
  ...over,
});

describe('a usual week with evenings', () => {
  it('names the daytime runs, then the evenings', () => {
    expect(
      usualDaysWords([
        day(1),
        day(2, { evening: true, endTime: '21:00' }),
        day(3, { evening: true }),
        day(6, { evening: true, isActive: false }),
      ]),
    ).toBe(
      'Mon 09:00 to 17:00; Tue 09:00 to 18:00; Wed 09:00 to 17:00; evenings Tue and Wed 18:00 to 21:00; Sat 18:00 to 21:00',
    );
  });
});
