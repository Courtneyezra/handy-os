/**
 * Where a job's photos and the customer's signature are kept. The production store is the
 * S3-compatible one (`s3-store.ts`). This file is the interface and the memory fake. No provider keys.
 */
import { createHash, randomUUID } from 'node:crypto';
import { refuseProductionHost } from '@handy-os/contracts';

export interface StoredObject {
  storageKey: string;
  contentHash: string;
}

export interface ObjectStore {
  put(input: { businessId: string; bytes: Uint8Array; contentType: string }): Promise<StoredObject>;
  /** A URL the sheet can hand out, or null when this store does not know the key. */
  readUrl(storageKey: string): string | null;
}

/** An in-memory store. Keys are `memory/<business>/<id>`. A process restart forgets them. */
export function memoryObjectStore(): ObjectStore {
  refuseProductionHost('the memory object store');
  const held = new Set<string>();
  return {
    async put({ businessId, bytes }) {
      const contentHash = createHash('sha256').update(bytes).digest('hex');
      const storageKey = `memory/${businessId}/${randomUUID()}`;
      held.add(storageKey);
      return { storageKey, contentHash };
    },
    readUrl(storageKey) {
      return held.has(storageKey) ? `memory://${storageKey}` : null;
    },
  };
}
