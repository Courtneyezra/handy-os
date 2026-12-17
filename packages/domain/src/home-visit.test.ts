/**
 * The home visit's rules. The intent is change 4 of the approved landlord plan (home visits): two
 * visits a year, "at least 24 hours' written notice to the tenant; no finish with a room or alarm
 * missed; before and after photos for each fix".
 */
import { describe, expect, it } from 'vitest';
import {
  homeVisitMinutes,
  nextHomeVisitDue,
  noticeInTime,
  roomsForLetRooms,
  suggestedUpkeep,
  visitLineGaps,
  type VisitChecklistLine,
} from './home-visit';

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

describe('a home let room by room (HAO-1043 part 2)', () => {
  it('holds 10 more minutes of diary for each let room beyond the first', () => {
    expect(homeVisitMinutes(null)).toBe(120);
    expect(homeVisitMinutes(2)).toBe(130);
    expect(homeVisitMinutes(6)).toBe(170);
  });

  it('replaces the bedroom line with a line for each let room, where the bedroom stood', () => {
    expect(roomsForLetRooms(['Kitchen', 'Bedroom', 'Outside'], 3)).toEqual([
      'Kitchen',
      'Let room 1',
      'Let room 2',
      'Let room 3',
      'Outside',
    ]);
  });

  it('resizes the let-room lines an earlier visit left and leaves a one-household home alone', () => {
    expect(roomsForLetRooms(['Kitchen', 'Let room 1', 'Let room 2', 'Let room 3'], 2)).toEqual([
      'Kitchen',
      'Let room 1',
      'Let room 2',
    ]);
    expect(roomsForLetRooms(['Kitchen', 'Bedroom'], null)).toEqual(['Kitchen', 'Bedroom']);
  });
});

describe("the upkeep score a visit suggests (the captain's pick on the landlord plan: the tenant's upkeep, 1 to 5, for the landlord)", () => {
  it.each<[string, (number | null)[], number | null]>([
    ['no room gave one', [null, null], null],
    ['no rooms', [], null],
    ['one room of 4', [4, null], 4],
    ['4, 5 and 3 average to 4', [4, 5, 3], 4],
    ['2 and 3 round up to 3', [2, 3], 3],
    ['1 and 2 round up to 2', [1, 2], 2],
  ])('%s', (_, rooms, score) => {
    expect(suggestedUpkeep(rooms)).toBe(score);
  });
});
