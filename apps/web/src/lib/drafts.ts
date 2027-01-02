/**
 * HandyCam's drafts on the phone (HAO-2059 part offline-drafts). A find he made with no signal is kept
 * here, recording, words and photos together, until it is stored on the server or he discards it.
 * IndexedDB, because a recording is megabytes: localStorage holds text and little of it.
 * A draft is never read back for anyone but the person who made it, and none outlives a sign-out.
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
 * Draft keys this page has written or deleted. A key once deleted, by Discard or by sign-out, is never
 * written again: a send already under way, or a list read before the delete, cannot bring it back.
 */
const written = new Set<string>();
const gone = new Set<string>();
export const isGone = (effectKey: string): boolean => gone.has(effectKey);
export class DraftGoneError extends Error {}
/**
 * Whether a send may still call the API for this draft. Asked right before each call: the phone's own
 * store is the answer (a delete from another tab counts), and a key this page deleted never passes.
 * A draft the phone could not keep (`kept` false) has no row to find, so only the delete stops it.
 */
export async function stillHeld(effectKey: string, kept: boolean): Promise<boolean> {
  if (gone.has(effectKey)) return false;
  if (!kept) return true;
  const rows = await run('readonly', (store) => store.count(effectKey)).catch(() => 1);
  return rows > 0 && !gone.has(effectKey);
}

export async function putDraft(draft: Draft): Promise<void> {
  if (gone.has(draft.effectKey)) throw new DraftGoneError('the draft was deleted');
  const { video, voice, photos, ...rest } = draft;
  const kept: Kept = {
    ...rest,
    ...(video ? { video: await keep(video) } : {}),
    ...(voice ? { voice: { file: await keep(voice.file), seconds: voice.seconds } } : {}),
    photos: await Promise.all(photos.map(keep)),
  };
  await run('readwrite', (store) => store.put(kept));
  written.add(draft.effectKey);
  // A delete that came in while the bytes were being read wins.
  if (gone.has(draft.effectKey)) {
    await run('readwrite', (store) => store.delete(draft.effectKey));
    throw new DraftGoneError('the draft was deleted');
  }
}
/** The mark is made before the delete is asked, so a send that starts meanwhile already finds it gone. */
export const removeDraft = (effectKey: string): Promise<unknown> => {
  gone.add(effectKey);
  return run('readwrite', (store) => store.delete(effectKey));
};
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
  const held = await allDrafts();
  await Promise.all(
    held.filter((draft) => draft.partyId !== partyId).map((draft) => removeDraft(draft.effectKey)),
  );
  return held.filter((draft) => draft.partyId === partyId);
}
/** Sign-out: nothing of his stays on the phone. */
export async function forgetDrafts(): Promise<void> {
  // Marked and cleared in one transaction's reach: the keys read inside the clear are marked first.
  for (const key of written) gone.add(key);
  await run('readwrite', (store) => {
    const request = store.getAllKeys();
    request.onsuccess = () => {
      for (const key of request.result) gone.add(String(key));
      store.clear();
    };
    return request;
  });
}
