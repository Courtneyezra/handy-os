// @vitest-environment jsdom
/**
 * HandyCam's drafts on the phone (HAO-2059 part offline-drafts, acceptances 3 and 4): what is kept comes
 * back byte for byte, and a draft deleted by Discard or sign-out is never written again, even by a send
 * that was already under way.
 */
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import {
  allDrafts,
  DraftGoneError,
  draftsOf,
  forgetDrafts,
  putDraft,
  removeDraft,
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

  it('never write a draft again once it was removed, so a send under way cannot bring it back', async () => {
    const kept = draft();
    await putDraft(kept);
    await removeDraft(kept.effectKey);
    await expect(putDraft({ ...kept, state: 'review' })).rejects.toBeInstanceOf(DraftGoneError);
    expect(await allDrafts()).toEqual([]);
  });

  it('are all gone after sign-out, and none written again by work queued before it', async () => {
    const one = draft();
    const two = draft();
    await putDraft(one);
    await putDraft(two);
    await forgetDrafts();
    expect(await allDrafts()).toEqual([]);
    await expect(putDraft(one)).rejects.toBeInstanceOf(DraftGoneError);
    await expect(putDraft(two)).rejects.toBeInstanceOf(DraftGoneError);
    expect(await allDrafts()).toEqual([]);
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
