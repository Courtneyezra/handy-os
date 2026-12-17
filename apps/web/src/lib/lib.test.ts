/** The small rules the screens stand on: labels, the navigation, and which session a build runs on. */
import { ROLE_CAPABILITIES, ROLES } from '@handy-os/contracts';
import { describe, expect, it } from 'vitest';
import type { ApiClient } from '../api/client';
import { chooseSession } from '../session/choose';
import { navFor } from '../shell/nav';
import { uploadJobFile } from './files';
import { minutesLabel, plural, spanLabel, timeLabel, wordsOf } from './format';

describe('labels', () => {
  it('say a working time the way a person would', () => {
    expect([0, 45, 60, 90, 240, 330].map(minutesLabel)).toEqual([
      '0 min',
      '45 min',
      '1h',
      '1h 30m',
      '4h',
      '5h 30m',
    ]);
  });

  // The ask: a desk card under a minute old reads "just now".
  it('say how long between two moments, coarsely and never backwards', () => {
    const from = new Date('2026-10-06T10:00:00Z');
    const after = (minutes: number) => spanLabel(from, new Date(from.getTime() + minutes * 60_000));
    expect([0, 1, 59, 60, 179, 1439, 1440, 4320].map(after)).toEqual([
      'just now',
      '1 min',
      '59 min',
      '1h',
      '2h',
      '23h',
      '1 day',
      '3 days',
    ]);
    expect(after(-30)).toBe('just now');
  });

  it('give the time on Nottingham’s clock, with the day when it is not today', () => {
    const now = new Date('2026-10-06T10:00:00Z');
    expect(timeLabel('2026-10-06T10:20:00Z', now)).toBe('11:20');
    expect(timeLabel('2026-10-05T08:00:00Z', now)).toBe('Mon 5 Oct, 09:00');
    // Winter: the clock is the same as UTC.
    expect(timeLabel('2026-12-01T09:30:00Z', new Date('2026-12-01T12:00:00Z'))).toBe('09:30');
    // Late evening in UTC is already tomorrow in Nottingham in summer.
    expect(timeLabel('2026-07-01T23:30:00Z', new Date('2026-07-01T12:00:00Z'))).toBe('Thu 2 Jul, 00:30');
  });

  it('turn a vocabulary word into words, and count things', () => {
    expect(wordsOf('refund_request')).toBe('Refund request');
    expect(wordsOf('job.stage_changed')).toBe('Job stage changed');
    expect([plural(1, 'offer'), plural(2, 'offer'), plural(2, 'handyman', 'handymen')]).toEqual([
      '1 offer',
      '2 offers',
      '2 handymen',
    ]);
  });
});

describe('the navigation', () => {
  it('is what each role’s capabilities open, and nothing for a role that opens no screen', () => {
    const labels = Object.fromEntries(
      ROLES.map((role) => [role, navFor(ROLE_CAPABILITIES[role]).map((item) => item.label)]),
    );
    expect(labels).toEqual({
      // Ruling 290: the desk took in its own pages, and the ones it did not are the founder's alone.
      owner: ['The week', 'Who books', 'Desk', 'CIS return', 'Quote page', 'Feed', 'Settings', 'Scoreboard'],
      admin: ['Desk', 'Settings'],
      operator: ['Desk'],
      contractor: ['Feed', 'Work', 'Today', 'Messages', 'Me'],
      customer: [],
      // Change 3 of the approved landlord plan: a signed-in landlord has their own page.
      landlord: ['Your homes'],
      tenant: [],
    });
    expect(navFor([])).toEqual([]);
  });

  it('follows the capability, not the role: a page that left the desk needs the founder’s right as well as its own', () => {
    expect(navFor(['desk.view_all']).map((item) => item.label)).toEqual([]);
    expect(navFor(['desk.view_all', 'business.manage']).map((item) => item.label)).toEqual([
      'The week',
      'Who books',
      'CIS return',
      'Scoreboard',
    ]);
    expect(navFor(['approvals.decide']).map((item) => item.label)).toEqual(['Desk']);
    expect(navFor(['offers.respond']).map((item) => item.label)).toEqual(['Work', 'Today']);
    expect(navFor(['jobs.view_assigned']).map((item) => item.label)).toEqual([
      'Work',
      'Today',
      'Messages',
      'Me',
    ]);
    expect(navFor(['business.manage']).map((item) => item.label)).toEqual([
      'The week',
      'Who books',
      'Scoreboard',
    ]);
  });
});

describe('the session a build runs on', () => {
  it('is Clerk when a key is configured, and nobody at all with no key', () => {
    expect(chooseSession({ clerkPublishableKey: 'pk_test_example' })).toBe('clerk');
    expect(chooseSession({})).toBe('none');
    expect(chooseSession({ clerkPublishableKey: '' })).toBe('none');
    expect(chooseSession({ clerkPublishableKey: '  ' })).toBe('none');
  });
});

describe('a job file upload', () => {
  const JOB = '11111111-1111-4111-8111-111111111111';
  const DOC = '22222222-2222-4222-8222-222222222222';
  const fakeClient = (granted: unknown) => {
    const calls: string[] = [];
    const client = {
      get: () => Promise.reject(new Error('unexpected')),
      post: (key: string) => {
        calls.push(key);
        if (key === 'jobFileUpload') return Promise.resolve(granted);
        return Promise.resolve({
          documentId: DOC,
          durability: 'stored',
          url: 'https://files.example.invalid/read',
        });
      },
      put: (url: string) => {
        calls.push(`put ${url}`);
        return Promise.resolve();
      },
    } as unknown as ApiClient;
    return { client, calls };
  };
  const file = () => new File([Uint8Array.from([1, 2, 3])], 'sig.png', { type: 'image/png' });

  it('puts the bytes and confirms when the API hands out an upload URL', async () => {
    const { client, calls } = fakeClient({
      documentId: DOC,
      uploadUrl: 'https://files.example.invalid/upload',
      headers: { 'content-type': 'image/png' },
    });
    expect(await uploadJobFile(client, JOB, file(), 'signature')).toMatchObject({ documentId: DOC });
    expect(calls).toEqual(['jobFileUpload', 'put https://files.example.invalid/upload', 'jobFileStored']);
  });

  it('takes a file already stored as done, with nothing to put or confirm', async () => {
    const stored = { documentId: DOC, durability: 'stored', url: 'https://files.example.invalid/read' };
    const { client, calls } = fakeClient(stored);
    expect(await uploadJobFile(client, JOB, file(), 'signature')).toEqual(stored);
    expect(calls).toEqual(['jobFileUpload']);
  });
});
