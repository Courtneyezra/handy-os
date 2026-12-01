/**
 * The quote page's web-sized photos, kept in the process once read from the store. A copy's
 * address carries its own hash, so the bytes under a hash never change and need no invalidation:
 * the oldest are dropped once the cache holds more than its budget. A customer's browser keeps the
 * copy itself; this saves the store round trip for the next customer of the same business.
 */

/** About forty heroes at 1600px, or a few hundred gallery tiles. */
export const PAGE_IMAGE_CACHE_BYTES = 24 * 1024 * 1024;

export interface PageImageCache {
  /** The bytes under `sha256`, read with `load` the first time and kept. Null is not kept. */
  read(sha256: string, load: () => Promise<Uint8Array | null>): Promise<Uint8Array | null>;
  /** How many bytes are held. */
  readonly size: number;
}

export function pageImageCache(budget: number = PAGE_IMAGE_CACHE_BYTES): PageImageCache {
  // A Map keeps insertion order: re-inserting on a hit makes the first key the least recently read.
  const held = new Map<string, Uint8Array>();
  let size = 0;
  return {
    get size() {
      return size;
    },
    async read(sha256, load) {
      const hit = held.get(sha256);
      if (hit) {
        held.delete(sha256);
        held.set(sha256, hit);
        return hit;
      }
      const bytes = await load();
      if (!bytes || bytes.byteLength > budget) return bytes;
      held.set(sha256, bytes);
      size += bytes.byteLength;
      for (const [key, value] of held) {
        if (size <= budget) break;
        held.delete(key);
        size -= value.byteLength;
      }
      return bytes;
    },
  };
}
