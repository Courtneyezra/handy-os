/**
 * The home visit's rules. The intent is change 4 of the approved landlord plan (home visits): two
 * visits a year, "at least 24 hours' written notice to the tenant; no finish with a room or alarm
 * missed; before and after photos for each fix".
 */
import { describe, expect, it } from 'vitest';
import { nextHomeVisitDue, noticeInTime, visitLineGaps, type VisitChecklistLine } from './home-visit';

const untouched: VisitChecklistLine = {
  kind: 'room',
  state: null,
  note: '',
  fixMinutes: 0,
  hasPhoto: false,
  hasBefore: false,
  hasAfter: false,
};

describe('what a checklist line still needs', () => {
  it.each<[string, Partial<VisitChecklistLine>, string[]]>([
    ['a room nobody has answered', {}, ['answer']],
    ['a good room without its photo', { state: 'good' }, ['photo']],
    ['a good alarm, which needs no photo', { kind: 'smoke_alarm', state: 'good' }, []],
    ['smoke alarms marked as not there', { kind: 'smoke_alarm', state: 'not_here' }, ['answer']],
    ['damp marked as not there', { kind: 'damp', state: 'not_here' }, ['answer']],
    ['a home with no carbon monoxide alarm to have', { kind: 'co_alarm', state: 'not_here' }, []],
    ['a fix with nothing shown', { state: 'fixed' }, ['note', 'before_photo', 'after_photo', 'fix_minutes']],
    [
      'a fix with only its after photo',
      { state: 'fixed', note: 'Seal replaced', fixMinutes: 15, hasAfter: true, hasPhoto: true },
      ['before_photo'],
    ],
    ['an alarm that needs work', { kind: 'smoke_alarm', state: 'needs_work' }, ['note', 'photo']],
  ])('%s', (_, line, needs) => {
    expect(visitLineGaps({ ...untouched, ...line })).toEqual(needs);
  });
});

describe('when the next visit falls due', () => {
  it.each([
    ['2026-10-28', '2027-04-28'],
    ['2026-08-31', '2027-02-28'],
    ['2027-08-31', '2028-02-29'],
  ])('six months after %s is %s', (visited, due) => {
    expect(nextHomeVisitDue(visited)).toBe(due);
  });
});

describe('a tenant’s notice', () => {
  const starts = new Date('2026-10-29T08:00:00Z');
  it('is in time a full 24 hours ahead and not a minute less', () => {
    expect(noticeInTime(new Date('2026-10-28T08:00:00Z'), starts)).toBe(true);
    expect(noticeInTime(new Date('2026-10-28T08:01:00Z'), starts)).toBe(false);
  });
});
