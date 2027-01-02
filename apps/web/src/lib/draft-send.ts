/**
 * Sending one draft from the phone: its files first, then the find under the draft's effect key. Where
 * the files are stored already the server hands them back, so a send that broke half way starts over
 * without making a second copy, and the key makes one find of every send.
 */
import type { ApiClient } from '../api/client';
import { ApiFailure } from '../api/client';
import type { Draft } from './drafts';
import { uploadJobFile } from './files';

/**
 * `sent`: stored, so the draft can go. `offline`: no signal. `review`: the job's scope moved on, so
 * he reads it again first. `waiting`: another find on the job is still with Handy. `failed`: the
 * server will not take it as it is, and it stays for him to read.
 */
export type SendOutcome = 'sent' | 'offline' | 'review' | 'waiting' | 'failed';

/**
 * `held` is asked right before every call to the API, each step of an upload included. Once it says no the send stops
 * and answers `gone`: a draft he discarded or signed out never reaches the server.
 */
export async function sendDraft(
  rawClient: ApiClient,
  draft: Draft,
  held: () => Promise<boolean>,
): Promise<SendOutcome | 'gone'> {
  const stopped = Symbol('gone');
  // Every call of the send, the upload's own three included, asks first.
  const client: ApiClient = {
    ...rawClient,
    post: async (...args) => {
      if (!(await held())) throw stopped;
      return rawClient.post(...args);
    },
    put: async (...args) => {
      if (!(await held())) throw stopped;
      return rawClient.put(...args);
    },
  };
  try {
    const video = draft.video
      ? await uploadJobFile(client, draft.jobId, draft.video, 'extra_work_video')
      : null;
    const voice = draft.voice
      ? await uploadJobFile(client, draft.jobId, draft.voice.file, 'extra_work_voice')
      : null;
    const photoIds: string[] = [];
    for (const photo of draft.photos)
      photoIds.push((await uploadJobFile(client, draft.jobId, photo, 'extra_work_photo')).documentId);
    await client.post(
      'jobExtraWork',
      { jobId: draft.jobId },
      {
        effectKey: draft.effectKey,
        ...(draft.scopeVersion === null ? {} : { scopeVersion: draft.scopeVersion }),
        ...(video ? { videoId: video.documentId } : {}),
        ...(voice && draft.voice ? { voiceId: voice.documentId, voiceSeconds: draft.voice.seconds } : {}),
        ...(draft.description ? { description: draft.description } : {}),
        ...(photoIds.length ? { photoIds } : {}),
      },
    );
    return 'sent';
  } catch (error) {
    if (error === stopped) return 'gone';
    // Not an answer at all (a login that cannot be renewed with no signal): the draft is kept and tried again.
    if (!(error instanceof ApiFailure)) return 'offline';
    // No answer, or one cut short after the server may have acted on it: the same key is sent again.
    if (error.status === 0 || error.status >= 500) return 'offline';
    if (error.code === 'scope_changed') return 'review';
    if (error.code === 'extra_open') return 'waiting';
    return 'failed';
  }
}
