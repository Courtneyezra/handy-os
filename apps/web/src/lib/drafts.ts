/**
 * HandyCam's drafts on the phone (HAO-2059 part offline-drafts). A find he made with no signal is kept
 * here, recording, words and photos together, until it is stored on the server or he discards it.
 * IndexedDB, because a recording is megabytes: localStorage holds text and little of it.
 * A draft is never read back for anyone but the person who made it, and none outlives a sign-out.
 * Nothing here sends by itself: a draft goes when he taps Send and the screen waits for the answer.
 */
export interface Draft {
  /** The draft's one effect key: the server makes one find of it however often it is sent. */
  effectKey: string;
  partyId: string;
  jobId: string;
  /** What the job is called, so the phone can name it with no signal. */
  title: string;
  /** The approved quote's version he made it against. Null where none stood. */
  scopeVersion: number | null;
  /** `review`: the job's scope moved on while it waited, and he reads it against the latest before it goes. */
  state: 'pending' | 'review';
  video?: File;
  voice?: { file: File; seconds: number };
  description?: string;
  photos: File[];
  savedAt: number;
}

/**
 * A file as the phone keeps it: its bytes, name and type. Bytes rather than the File itself, since
 * Safari has lost Blobs stored in IndexedDB and a File does not survive every structured clone.
 */
interface KeptFile {
  bytes: ArrayBuffer;
  name: string;
  type: string;
}
type Kept = Omit<Draft, 'video' | 'voice' | 'photos'> & {
  video?: KeptFile;
  voice?: { file: KeptFile; seconds: number };
  photos: KeptFile[];
};

const keep = async (file: File): Promise<KeptFile> => ({
  bytes: await file.arrayBuffer(),
  name: file.name,
  type: file.type,
});
const restore = (kept: KeptFile): File => new File([kept.bytes], kept.name, { type: kept.type });

const DATABASE = 'handy-drafts';
const STORE = 'drafts';

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: 'effectKey' });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('the phone keeps no drafts'));
  });
}

async function run<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = db.transaction(STORE, mode);
      const request = work(transaction.objectStore(STORE));
      transaction.oncomplete = () => resolve(request.result);
      transaction.onerror = () => reject(transaction.error ?? new Error('the draft was not kept'));
      transaction.onabort = () => reject(transaction.error ?? new Error('the draft was not kept'));
    });
  } finally {
    db.close();
  }
}

/**
 * Whether the phone may hold a draft at all, kept outside the draft store. Sign-out asks this and
 * nothing else when it finds no draft, so a phone whose storage is broken or refused can still sign out.
 */
const HELD = 'handy-drafts-held';
const holdsAny = (): boolean => {
  try {
    return localStorage.getItem(HELD) !== null;
  } catch {
    return true;
  }
};
const markHeld = (on: boolean): void => {
  try {
    if (on) localStorage.setItem(HELD, '1');
    else localStorage.removeItem(HELD);
  } catch {
    // Unreadable later means held: sign-out then goes to the store.
  }
};

/** The sends and first writes under way on this page. Sign-out never clears the store under one. */
const working = new Set<Promise<unknown>>();
export class DraftsBusyError extends Error {}
export const draftsBusy = (): boolean => working.size > 0;
/** Run one foreground send (its first write included) so that sign-out sees it. */
export function whileWorking<T>(work: () => Promise<T>): Promise<T> {
  const running = work();
  working.add(running);
  const done = () => void working.delete(running);
  running.then(done, done);
  return running;
}

export async function putDraft(draft: Draft): Promise<void> {
  const { video, voice, photos, ...rest } = draft;
  const kept: Kept = {
    ...rest,
    ...(video ? { video: await keep(video) } : {}),
    ...(voice ? { voice: { file: await keep(voice.file), seconds: voice.seconds } } : {}),
    photos: await Promise.all(photos.map(keep)),
  };
  markHeld(true);
  await run('readwrite', (store) => store.put(kept));
}
export async function removeDraft(effectKey: string): Promise<void> {
  await run('readwrite', (store) => store.delete(effectKey));
  if ((await run('readonly', (store) => store.count())) === 0) markHeld(false);
}
/** Every draft on the phone, oldest first. */
export const allDrafts = async (): Promise<Draft[]> =>
  ((await run('readonly', (store) => store.getAll())) as Kept[])
    .map(({ video, voice, photos, ...rest }): Draft => ({
      ...rest,
      ...(video ? { video: restore(video) } : {}),
      ...(voice ? { voice: { file: restore(voice.file), seconds: voice.seconds } } : {}),
      photos: photos.map(restore),
    }))
    .sort((a, b) => a.savedAt - b.savedAt);
/** Drafts of one person; anyone else's are the phone's previous owner's and are dropped here. */
export async function draftsOf(partyId: string): Promise<Draft[]> {
  if (!holdsAny()) return [];
  const held = await allDrafts();
  await Promise.all(
    held.filter((draft) => draft.partyId !== partyId).map((draft) => removeDraft(draft.effectKey)),
  );
  return held.filter((draft) => draft.partyId === partyId);
}
/**
 * Sign-out: nothing of his stays on the phone. Refused while a send is under way, whose first write
 * could otherwise land after the store is cleared. With no draft held it never opens the store.
 */
export async function forgetDrafts(): Promise<void> {
  if (draftsBusy()) throw new DraftsBusyError('a find is still being sent');
  if (!holdsAny()) return;
  await run('readwrite', (store) => store.clear());
  markHeld(false);
}
