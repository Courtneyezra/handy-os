/**
 * The job's files live in the one object store (@handy-os/money). Re-exported here so a job command
 * does not grow a second store. The memory store is what tests and a local run use.
 */
import { createHash } from 'node:crypto';
import type { ObjectStore } from '@handy-os/money';

export {
  isMemoryObjectStore,
  memoryObjectStore,
  objectStoreFromEnv,
  type MemoryObjectStore,
  type ObjectStore,
  type SignedUpload,
} from '@handy-os/money';

/** The key a document row points at. The business and the job are in it, so two businesses cannot collide. */
export function documentStorageKey(input: {
  businessId: string;
  jobId: string;
  kind: string;
  taskId: string | null;
  sha256: string;
}): string {
  return `${input.businessId}/${input.jobId}/${input.kind}/${input.taskId ?? 'job'}/${input.sha256}`;
}

interface DocumentObject {
  storageKey: string;
  contentHash: string | null;
  durability: string;
}

/**
 * The document's bytes are in the store and are the file that was named. A durable store's row is
 * `stored` only once its upload was confirmed against the hash, so the row answers without a
 * download. The memory store never flips a row, so its bytes are read back and hashed.
 */
export async function documentUploaded(
  store: Pick<ObjectStore, 'durability' | 'get'>,
  document: DocumentObject,
): Promise<boolean> {
  if (store.durability === 'stored') return document.durability === 'stored';
  if (!document.contentHash) return false;
  const object = await store.get(document.storageKey);
  return !!object && createHash('sha256').update(object.bytes).digest('hex') === document.contentHash;
}

/** A read link for the document, or null while its upload to the durable store is still pending. */
export async function signDocumentRead(
  store: ObjectStore,
  document: Pick<DocumentObject, 'storageKey' | 'durability'>,
): Promise<string | null> {
  if (store.durability === 'stored' && document.durability !== 'stored') return null;
  return store.signRead(document.storageKey);
}
