// @vitest-environment jsdom
/**
 * HandyCam's drafts on the phone (HAO-2059 part offline-drafts, acceptances 3 and 4): what is kept comes
 * back byte for byte, sign-out is refused under a send, and it never opens a store it has no draft in.
 */
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  allDrafts,
  DraftsBusyError,
  draftsOf,
  forgetDrafts,
  putDraft,
  DraftsClosedError,
  reopenDrafts,
  whileClosing,
  whileWorking,
  type Draft,
} from './drafts';

const ME = '00000000-0000-4000-8000-000000000001';
const OTHER = '00000000-0000-4000-8000-000000000002';
let n = 0;
const draft = (over: Partial<Draft> = {}): Draft => ({
  effectKey: `00000000-0000-4000-8000-0000000001${String(++n).padStart(2, '0')}`,
  partyId: ME,
  jobId: '00000000-0000-4000-8000-000000000010',
  title: 'Re-grout the bathroom tiles',
  scopeVersion: 3,
  state: 'pending',
  video: new File(['synthetic video'], 'find.mp4', { type: 'video/mp4' }),
  description: 'The seal is gone too.',
  photos: [new File(['png bytes'], 'grout.png', { type: 'image/png' })],
  savedAt: n,
  ...over,
});

afterEach(async () => {
  localStorage.clear();
  reopenDrafts();
  await indexedDB.databases().then((all) => Promise.all(all.map((db) => indexedDB.deleteDatabase(db.name!))));
});

describe('the drafts kept on the phone', () => {
  it('give back the recording, words and photo as they were put in', async () => {
    const kept = draft();
    await putDraft(kept);
    const [back] = await allDrafts();
    expect(back).toMatchObject({
      effectKey: kept.effectKey,
      description: 'The seal is gone too.',
      scopeVersion: 3,
    });
    expect(await back!.video!.text()).toBe('synthetic video');
    expect(back!.video!.type).toBe('video/mp4');
    expect(await back!.photos[0]!.text()).toBe('png bytes');
  });

  it('are all gone after sign-out', async () => {
    await putDraft(draft());
    await putDraft(draft());
    await forgetDrafts();
    expect(await allDrafts()).toEqual([]);
  });

  it('are not cleared under a send that is still writing: sign-out is refused until it ends', async () => {
    const kept = draft();
    let finish!: () => void;
    const gate = new Promise<void>((resolve) => (finish = resolve));
    const sending = whileWorking(async () => {
      await putDraft(kept);
      await gate;
    });
    await expect(forgetDrafts()).rejects.toBeInstanceOf(DraftsBusyError);
    finish();
    await sending;
    await forgetDrafts();
    expect(await allDrafts()).toEqual([]);
  });

  it('let a phone with no drafts sign out without opening the store at all', async () => {
    await putDraft(draft());
    await forgetDrafts();
    const opened = vi.spyOn(indexedDB, 'open').mockImplementation(() => {
      throw new Error('the phone refuses storage');
    });
    await expect(forgetDrafts()).resolves.toBeUndefined();
    expect(opened).not.toHaveBeenCalled();
    opened.mockRestore();
  });

  it('go to the store at sign-out while one is held, so a broken store is told, not hidden', async () => {
    await putDraft(draft());
    const opened = vi.spyOn(indexedDB, 'open').mockImplementation(() => {
      throw new Error('the phone refuses storage');
    });
    await expect(forgetDrafts()).rejects.toThrow('refuses storage');
    opened.mockRestore();
    await forgetDrafts();
  });

  it('start no send once sign-out has begun, until a new sign-in', async () => {
    await putDraft(draft());
    await forgetDrafts();
    await expect(whileWorking(async () => 'sent')).rejects.toBeInstanceOf(DraftsClosedError);
    reopenDrafts();
    await expect(whileWorking(async () => 'sent')).resolves.toBe('sent');
  });

  it('start no send while a discard is under way, and no discard under a send', async () => {
    let finish!: () => void;
    const gate = new Promise<void>((resolve) => (finish = resolve));
    const discarding = whileClosing(() => gate);
    await expect(whileWorking(async () => 'sent')).rejects.toBeInstanceOf(DraftsClosedError);
    finish();
    await discarding;
    let end!: () => void;
    const sending = whileWorking(() => new Promise<void>((resolve) => (end = resolve)));
    await expect(whileClosing(async () => 'gone')).rejects.toBeInstanceOf(DraftsBusyError);
    end();
    await sending;
  });

  it('list what the store holds, whatever the separate marker says', async () => {
    const kept = draft();
    await putDraft(kept);
    localStorage.clear();
    reopenDrafts();
    expect((await draftsOf(ME)).map((held) => held.effectKey)).toEqual([kept.effectKey]);
  });

  it('hand one person only their own, and drop what another left', async () => {
    const mine = draft();
    const theirs = draft({ partyId: OTHER });
    await putDraft(mine);
    await putDraft(theirs);
    expect((await draftsOf(ME)).map((held) => held.effectKey)).toEqual([mine.effectKey]);
    expect((await allDrafts()).map((held) => held.effectKey)).toEqual([mine.effectKey]);
  });
});
