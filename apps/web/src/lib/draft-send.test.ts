// @vitest-environment jsdom
/**
 * HandyCam's drafts on the phone (HAO-2059 part offline-drafts, acceptance 4): a draft he discards, or
 * that sign-out clears, while its send is under way never reaches the API again. The send asks the
 * phone's store right before each call, and the store is real here; only the server is a recorder.
 */
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import type { ApiClient } from '../api/client';
import { sendDraft } from './draft-send';
import { forgetDrafts, putDraft, removeDraft, stillHeld, type Draft } from './drafts';

const DOC = '00000000-0000-4000-8000-000000000891';
/** A fresh key each time: a key deleted on this page is never written again. */
let n = 0;
const made = (): Draft => ({
  effectKey: `00000000-0000-4000-8000-0000000001${String(++n).padStart(2, '0')}`,
  partyId: '00000000-0000-4000-8000-000000000001',
  jobId: '00000000-0000-4000-8000-000000000010',
  title: 'Re-grout the bathroom tiles',
  scopeVersion: 3,
  state: 'pending',
  video: new File(['synthetic video'], 'find.mp4', { type: 'video/mp4' }),
  photos: [new File(['png bytes'], 'grout.png', { type: 'image/png' })],
  savedAt: 1,
});

/** A server that records every call and holds the first answer until the test lets it go. */
function recorder() {
  const calls: string[] = [];
  let release!: () => void;
  const first = new Promise<void>((resolve) => (release = resolve));
  let reached!: () => void;
  const reachedFirst = new Promise<void>((resolve) => (reached = resolve));
  const note = async (call: string) => {
    calls.push(call);
    if (calls.length === 1) {
      reached();
      await first;
    }
  };
  const client = {
    post: async (key: string) => {
      await note(`post ${key}`);
      return {
        documentId: DOC,
        durability: 'stored',
        uploadUrl: 'https://files.example.invalid/up',
        headers: {},
      };
    },
    put: async () => {
      await note('put');
    },
  } as unknown as ApiClient;
  return { calls, client, release, reachedFirst };
}

afterEach(async () => {
  await indexedDB.databases().then((all) => Promise.all(all.map((db) => indexedDB.deleteDatabase(db.name!))));
});

describe('a send under way after the draft is gone', () => {
  it('stops at the next call when he discards the draft', async () => {
    const draft = made();
    await putDraft(draft);
    const server = recorder();
    const sending = sendDraft(server.client, draft, () => stillHeld(draft.effectKey, true));
    await server.reachedFirst;
    await removeDraft(draft.effectKey);
    server.release();
    expect(await sending).toBe('gone');
    expect(server.calls).toEqual(['post jobFileUpload']);
  });

  it('stops at the next call when sign-out clears the phone', async () => {
    const draft = made();
    await putDraft(draft);
    const server = recorder();
    const sending = sendDraft(server.client, draft, () => stillHeld(draft.effectKey, true));
    await server.reachedFirst;
    await forgetDrafts();
    server.release();
    expect(await sending).toBe('gone');
    expect(server.calls).toEqual(['post jobFileUpload']);
  });

  it('sends the whole draft while it is still on the phone', async () => {
    const draft = made();
    await putDraft(draft);
    const server = recorder();
    const sending = sendDraft(server.client, draft, () => stillHeld(draft.effectKey, true));
    await server.reachedFirst;
    server.release();
    expect(await sending).toBe('sent');
    expect(server.calls.at(-1)).toBe('post jobExtraWork');
  });
});
