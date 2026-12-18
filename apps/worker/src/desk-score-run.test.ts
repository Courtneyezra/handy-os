import { describe, expect, it } from 'vitest';
import { nextScoreRun } from './desk-score-run';

describe('nextScoreRun', () => {
  it('counts the day before the next 02:00 UTC', () => {
    expect(nextScoreRun(new Date('2026-11-10T09:30:00Z'))).toEqual({
      day: '2026-11-10',
      at: new Date('2026-11-11T02:00:00Z'),
    });
  });

  it('takes tonight when it is not yet 02:00, and counts the day that is just over', () => {
    expect(nextScoreRun(new Date('2026-11-10T01:00:00Z'))).toEqual({
      day: '2026-11-09',
      at: new Date('2026-11-10T02:00:00Z'),
    });
  });

  it('moves a night on when called at exactly 02:00, so the run in progress is not queued twice', () => {
    expect(nextScoreRun(new Date('2026-11-10T02:00:00Z')).day).toBe('2026-11-10');
  });
});
